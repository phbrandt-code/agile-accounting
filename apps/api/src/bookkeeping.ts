import { Hono, type Context } from "hono";
import { checkVoucher, isBalanceAccount, reversalRows, type DraftVoucher } from "@aa/core";
import type { AppEnv } from "./env";
import { balancesForYear } from "./importSie";
import { audit, multiInsert, newId } from "./util";

/** Löpande bokföring: konton, nya verifikationer, rättelser, räkenskapsår och huvudbok. */
export const bookkeeping = new Hono<AppEnv>();

type Role = "owner" | "accountant" | "viewer";

export async function role(c: Context<AppEnv>, cid: string): Promise<Role | null> {
  const r = await c.env.DB.prepare("SELECT role FROM memberships WHERE user_id = ? AND company_id = ?").bind(c.get("user").id, cid).first<{ role: Role }>();
  return r?.role ?? null;
}
export const canWrite = (r: Role | null) => r === "owner" || r === "accountant";
const today = () => new Date().toISOString().slice(0, 10);

export interface YearRow { id: string; start_date: string; end_date: string; locked_at: string | null }
export const getYear = (c: Context<AppEnv>, cid: string, yid: string) =>
  c.env.DB.prepare("SELECT id, start_date, end_date, locked_at FROM fiscal_years WHERE id = ? AND company_id = ?").bind(yid, cid).first<YearRow>();

// ---------- Kontoplan ----------

bookkeeping.get("/:cid/accounts", async (c) => {
  const cid = c.req.param("cid");
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const r = await c.env.DB.prepare(
    `SELECT a.number, a.name,
            (SELECT COUNT(*) FROM voucher_rows vr JOIN vouchers v ON v.id = vr.voucher_id WHERE v.company_id = a.company_id AND vr.account = a.number) AS uses
     FROM accounts a WHERE a.company_id = ? ORDER BY a.number`,
  )
    .bind(cid)
    .all<{ number: string; name: string; uses: number }>();
  return c.json(r.results);
});

bookkeeping.post("/:cid/accounts", async (c) => {
  const cid = c.req.param("cid");
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const { number, name } = await c.req.json<{ number: string; name: string }>();
  if (!/^[1-8]\d{3}$/.test(number ?? "") || !name?.trim()) return c.json({ error: "Ange ett fyrsiffrigt kontonummer (1000–8999) och ett namn" }, 422);
  const exists = await c.env.DB.prepare("SELECT 1 FROM accounts WHERE company_id = ? AND number = ?").bind(cid, number).first();
  if (exists) return c.json({ error: `Konto ${number} finns redan` }, 409);
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO accounts (company_id, number, name) VALUES (?, ?, ?)").bind(cid, number, name.trim()),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "account_create", entity: "account", entityId: number, details: { name } }),
  ]);
  return c.json({ ok: true });
});

// ---------- Verifikationer ----------

export interface NewVoucher extends DraftVoucher { series?: string }

/** Bygger satser som bokför en verifikation med nästa lediga nummer i serien, i samma transaktion. */
export function insertVoucher(c: Context<AppEnv>, cid: string, yid: string, v: NewVoucher, source: "manual" | "suggestion", correctsId: string | null) {
  const db = c.env.DB;
  const id = newId();
  const series = (v.series ?? "V").toUpperCase();
  const stmts = [
    db
      .prepare(
        `INSERT INTO vouchers (id, company_id, fiscal_year_id, series, number, date, text, registered_at, source, corrects_voucher_id, created_by)
         SELECT ?, ?, ?, ?, COALESCE(MAX(number), 0) + 1, ?, ?, ?, ?, ?, ? FROM vouchers WHERE fiscal_year_id = ? AND series = ?`,
      )
      .bind(id, cid, yid, series, v.date, v.text.trim(), today(), source, correctsId, c.get("user").id, yid, series),
    ...multiInsert(
      db,
      "INSERT INTO voucher_rows (voucher_id, row_no, account, amount_ore, text)",
      5,
      v.rows.map((r, i) => [id, i + 1, r.account, r.amount, r.text?.trim() || null]),
    ),
    audit(db, { companyId: cid, userId: c.get("user").id, action: correctsId ? "voucher_reverse" : "voucher_create", entity: "voucher", entityId: id, details: { correctsId, rows: v.rows.length } }),
  ];
  return { id, series, stmts };
}

export async function checkAgainstDb(c: Context<AppEnv>, cid: string, year: YearRow, v: DraftVoucher) {
  const accounts = await c.env.DB.prepare("SELECT number FROM accounts WHERE company_id = ?").bind(cid).all<{ number: string }>();
  return checkVoucher(v, { year: { start: year.start_date, end: year.end_date, locked: !!year.locked_at }, accounts: new Set(accounts.results.map((a) => a.number)) });
}

bookkeeping.post("/:cid/years/:yid/vouchers", async (c) => {
  const { cid, yid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const year = await getYear(c, cid, yid);
  if (!year) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const body = await c.req.json<NewVoucher>();
  const v: NewVoucher = {
    date: String(body.date ?? ""),
    text: String(body.text ?? ""),
    series: body.series,
    rows: (body.rows ?? []).map((r) => ({ account: String(r.account ?? "").trim(), amount: Number(r.amount), text: r.text })),
  };
  if (v.series !== undefined && !/^[A-Za-z]{1,3}$/.test(v.series)) return c.json({ ok: false, errors: ["Serien ska vara 1–3 bokstäver"] }, 422);
  const errors = await checkAgainstDb(c, cid, year, v);
  if (errors.length) return c.json({ ok: false, errors }, 422);
  const { id, stmts } = insertVoucher(c, cid, yid, v, "manual", null);
  await c.env.DB.batch(stmts);
  const created = await c.env.DB.prepare("SELECT series, number FROM vouchers WHERE id = ?").bind(id).first<{ series: string; number: number }>();
  return c.json({ ok: true, id, series: created!.series, number: created!.number });
});

/** Rättar en verifikation genom att bokföra en annullering med omvända belopp (BFL 5 kap 5 §). */
bookkeeping.post("/:cid/vouchers/:vid/reverse", async (c) => {
  const { cid, vid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const v = await c.env.DB.prepare("SELECT id, fiscal_year_id, series, number, date, text FROM vouchers WHERE id = ? AND company_id = ?")
    .bind(vid, cid)
    .first<{ id: string; fiscal_year_id: string; series: string; number: number; date: string; text: string }>();
  if (!v) return c.json({ ok: false, errors: ["Verifikationen finns inte"] }, 404);
  const already = await c.env.DB.prepare("SELECT series, number FROM vouchers WHERE corrects_voucher_id = ?").bind(vid).first<{ series: string; number: number }>();
  if (already) return c.json({ ok: false, errors: [`Verifikationen är redan annullerad av ${already.series}${already.number}`] }, 409);
  const year = (await getYear(c, cid, v.fiscal_year_id))!;
  const rows = await c.env.DB.prepare("SELECT account, amount_ore, text FROM voucher_rows WHERE voucher_id = ? ORDER BY row_no")
    .bind(vid)
    .all<{ account: string; amount_ore: number; text: string | null }>();
  const body = await c.req.json<{ date?: string }>().catch(() => ({}) as { date?: string });
  // Annulleringen dateras samma dag som originalet, eller ett valt datum i samma år.
  const draft: NewVoucher = {
    series: v.series,
    date: body.date ?? v.date,
    text: `Annullering av ${v.series}${v.number}: ${v.text}`.slice(0, 200),
    rows: reversalRows(rows.results.map((r) => ({ account: r.account, amount: r.amount_ore, text: r.text ?? undefined }))),
  };
  const errors = await checkAgainstDb(c, cid, year, draft);
  if (errors.length) return c.json({ ok: false, errors }, 422);
  const { id, stmts } = insertVoucher(c, cid, v.fiscal_year_id, draft, "manual", vid);
  await c.env.DB.batch(stmts);
  const created = await c.env.DB.prepare("SELECT series, number FROM vouchers WHERE id = ?").bind(id).first<{ series: string; number: number }>();
  return c.json({ ok: true, id, series: created!.series, number: created!.number });
});

// ---------- Räkenskapsår ----------

const addDays = (iso: string, d: number) => new Date(Date.parse(iso) + d * 864e5).toISOString().slice(0, 10);

/** Skapar ett nytt räkenskapsår. IB = föregående års UB för balanskonton. */
bookkeeping.post("/:cid/years", async (c) => {
  const cid = c.req.param("cid");
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const body = await c.req.json<{ start?: string; end?: string }>().catch(() => ({}) as { start?: string; end?: string });
  const prev = await c.env.DB.prepare("SELECT id, start_date, end_date, locked_at FROM fiscal_years WHERE company_id = ? ORDER BY end_date DESC LIMIT 1")
    .bind(cid)
    .first<YearRow>();
  const start = body.start ?? (prev ? addDays(prev.end_date, 1) : `${new Date().getUTCFullYear()}-01-01`);
  const end = body.end ?? `${Number(start.slice(0, 4)) + 1}-${start.slice(5, 7)}-${start.slice(8)}`.replace(/.*/, (s) => addDays(s, -1));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end <= start) return c.json({ error: "Ogiltiga datum" }, 422);
  const months = (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(end.slice(5, 7)) - Number(start.slice(5, 7)) + 1;
  if (months > 18) return c.json({ error: "Ett räkenskapsår får vara högst 18 månader" }, 422);
  const overlap = await c.env.DB.prepare("SELECT 1 FROM fiscal_years WHERE company_id = ? AND start_date <= ? AND end_date >= ?").bind(cid, end, start).first();
  if (overlap) return c.json({ error: "Året överlappar ett befintligt räkenskapsår" }, 409);
  if (prev && start !== addDays(prev.end_date, 1) && start > prev.end_date) {
    return c.json({ error: `Nya året måste börja ${addDays(prev.end_date, 1)}, dagen efter föregående år` }, 422);
  }

  const id = newId();
  const ib = prev && prev.end_date < start ? [...(await balancesForYear(c.env.DB, prev.id))].filter(([a, v]) => isBalanceAccount(a) && v !== 0) : [];
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO fiscal_years (id, company_id, start_date, end_date) VALUES (?, ?, ?, ?)").bind(id, cid, start, end),
    ...multiInsert(c.env.DB, "INSERT INTO opening_balances (fiscal_year_id, account, amount_ore)", 3, ib.map(([a, v]) => [id, a, v])),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "year_create", entity: "fiscal_year", entityId: id, details: { start, end, ibAccounts: ib.length } }),
  ]);
  return c.json({ ok: true, id, start, end, ibAccounts: ib.length });
});

bookkeeping.post("/:cid/years/:yid/lock", async (c) => {
  const { cid, yid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  if (!(await getYear(c, cid, yid))) return c.json({ error: "Finns inte" }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE fiscal_years SET locked_at = datetime('now') WHERE id = ? AND locked_at IS NULL").bind(yid),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "year_lock", entity: "fiscal_year", entityId: yid }),
  ]);
  return c.json({ ok: true });
});

/** Låser upp ett år. Kräver en anledning, som sparas i behandlingshistoriken. */
bookkeeping.post("/:cid/years/:yid/unlock", async (c) => {
  const { cid, yid } = c.req.param();
  if ((await role(c, cid)) !== "owner") return c.json({ error: "Bara ägaren kan låsa upp ett år" }, 403);
  const { reason } = await c.req.json<{ reason?: string }>().catch(() => ({}) as { reason?: string });
  if (!reason?.trim()) return c.json({ error: "Ange varför året låses upp" }, 422);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE fiscal_years SET locked_at = NULL WHERE id = ? AND company_id = ?").bind(yid, cid),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "year_unlock", entity: "fiscal_year", entityId: yid, details: { reason } }),
  ]);
  return c.json({ ok: true });
});

// ---------- Huvudbok ----------

bookkeeping.get("/:cid/years/:yid/ledger/:account", async (c) => {
  const { cid, yid, account } = c.req.param();
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  if (!(await getYear(c, cid, yid))) return c.json({ error: "Finns inte" }, 404);
  const [acc, ib, rows] = await Promise.all([
    c.env.DB.prepare("SELECT number, name FROM accounts WHERE company_id = ? AND number = ?").bind(cid, account).first<{ number: string; name: string }>(),
    c.env.DB.prepare("SELECT amount_ore FROM opening_balances WHERE fiscal_year_id = ? AND account = ?").bind(yid, account).first<{ amount_ore: number }>(),
    c.env.DB.prepare(
      `SELECT v.id AS voucher_id, v.series, v.number, v.date, v.text, r.amount_ore, r.text AS row_text
       FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id
       WHERE v.fiscal_year_id = ? AND r.account = ? ORDER BY v.date, v.series, v.number, r.row_no`,
    )
      .bind(yid, account)
      .all<{ voucher_id: string; series: string; number: number; date: string; text: string; amount_ore: number; row_text: string | null }>(),
  ]);
  let balance = isBalanceAccount(account) ? ib?.amount_ore ?? 0 : 0;
  const opening = balance;
  const lines = rows.results.map((r) => ({ ...r, balance: (balance += r.amount_ore) }));
  return c.json({ account: acc ?? { number: account, name: "" }, opening, closing: balance, lines });
});
