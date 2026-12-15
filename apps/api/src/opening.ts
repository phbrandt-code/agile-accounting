import { Hono, type Context } from "hono";
import { activeVouchers, closingBalances, isBalanceAccount, openingCheck, openingSteps, type ClosingVoucher, type OpeningYear } from "@aa/core";
import { canWrite, checkAgainstDb, getYear, insertVoucher, role, type NewVoucher } from "./bookkeeping";
import type { AppEnv } from "./env";
import { audit, multiInsert } from "./util";

/**
 * Årsöppning: ingående balanser och de första verifikationerna i ett nytt år
 * (nollställning av eget kapital, återföring av periodiseringar), utifrån förra
 * årets bokslut och hur tidigare år har öppnats. Förslagen granskas innan de bokförs.
 */
export const opening = new Hono<AppEnv>();

interface Year extends OpeningYear { id: string; locked: boolean; ib: Map<string, number> }

/** Alla år till och med det valda, äldst först, med ingående balanser och verifikationer. */
async function loadYears(c: Context<AppEnv>, cid: string, yid: string) {
  const db = c.env.DB;
  const year = await getYear(c, cid, yid);
  if (!year) return null;
  const [years, ib, rows, accounts] = await Promise.all([
    db.prepare("SELECT id, start_date, end_date, locked_at FROM fiscal_years WHERE company_id = ? AND start_date <= ? ORDER BY start_date").bind(cid, year.start_date)
      .all<{ id: string; start_date: string; end_date: string; locked_at: string | null }>(),
    db.prepare("SELECT ob.fiscal_year_id, ob.account, ob.amount_ore FROM opening_balances ob JOIN fiscal_years fy ON fy.id = ob.fiscal_year_id WHERE fy.company_id = ? AND fy.start_date <= ?")
      .bind(cid, year.start_date)
      .all<{ fiscal_year_id: string; account: string; amount_ore: number }>(),
    db
      .prepare(
        `SELECT v.id, v.fiscal_year_id, v.series, v.number, v.date, v.text, v.corrects_voucher_id, r.account, r.amount_ore
         FROM vouchers v JOIN voucher_rows r ON r.voucher_id = v.id JOIN fiscal_years fy ON fy.id = v.fiscal_year_id
         WHERE v.company_id = ? AND fy.start_date <= ? ORDER BY v.date, v.series, v.number, r.row_no`,
      )
      .bind(cid, year.start_date)
      .all<{ id: string; fiscal_year_id: string; series: string; number: number; date: string; text: string; corrects_voucher_id: string | null; account: string; amount_ore: number }>(),
    db.prepare("SELECT number, name FROM accounts WHERE company_id = ?").bind(cid).all<{ number: string; name: string }>(),
  ]);
  const byId = new Map<string, Year>();
  for (const y of years.results) byId.set(y.id, { id: y.id, start: y.start_date, end: y.end_date, locked: !!y.locked_at, ib: new Map(), vouchers: [] });
  for (const b of ib.results) byId.get(b.fiscal_year_id)?.ib.set(b.account, b.amount_ore);
  const vmap = new Map<string, ClosingVoucher>();
  for (const r of rows.results) {
    let v = vmap.get(r.id);
    if (!v) {
      v = { id: r.id, ref: `${r.series}${r.number}`, date: r.date, text: r.text, corrects: r.corrects_voucher_id, rows: [] };
      vmap.set(r.id, v);
      byId.get(r.fiscal_year_id)?.vouchers.push(v);
    }
    v.rows.push({ account: r.account, amount: r.amount_ore });
  }
  const list = [...byId.values()];
  const current = byId.get(yid)!;
  const history = list.filter((y) => y.end < current.start);
  const prev = history.at(-1) ?? null;
  return { current, history, prev, names: new Map(accounts.results.map((a) => [a.number, a.name])) };
}

function ubOf(y: Year) {
  const mv = new Map<string, number>();
  for (const v of y.vouchers) for (const r of v.rows) mv.set(r.account, (mv.get(r.account) ?? 0) + r.amount);
  return new Map([...closingBalances(y.ib, mv)].filter(([a, v]) => isBalanceAccount(a) && v !== 0));
}

opening.get("/:cid/years/:yid/opening", async (c) => {
  const { cid, yid } = c.req.param();
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const data = await loadYears(c, cid, yid);
  if (!data) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const { current, history, prev, names } = data;
  const named = <T extends { account: string }>(rows: T[]) => rows.map((r) => ({ ...r, name: names.get(r.account) ?? "" }));
  const check = prev ? openingCheck(current.ib, ubOf(prev)) : null;
  const steps = openingSteps({ start: current.start, end: current.end, opening: current.ib, vouchers: current.vouchers, history });
  return c.json({
    start: current.start,
    end: current.end,
    locked: current.locked,
    previous: prev && {
      start: prev.start,
      end: prev.end,
      locked: prev.locked,
      // Skilt från 0: förra årets resultat är inte bokfört mot eget kapital ännu.
      unbookedResult: check!.previousImbalance,
      resultBooked: activeVouchers(prev.vouchers).some((v) => v.rows.some((r) => r.account === "8999")),
    },
    ibDiffs: check ? named(check.diffs) : [],
    ibAccounts: [...current.ib].filter(([, v]) => v !== 0).length,
    steps: steps.map((s) => ({ ...s, rows: named(s.rows) })),
  });
});

/** Sätter årets ingående balanser till föregående års utgående. Används när förra året har ändrats efter att det nya skapades. */
opening.post("/:cid/years/:yid/opening/ib", async (c) => {
  const { cid, yid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ ok: false, errors: ["Saknar behörighet"] }, 403);
  const data = await loadYears(c, cid, yid);
  if (!data) return c.json({ ok: false, errors: ["Räkenskapsåret finns inte"] }, 404);
  if (data.current.locked) return c.json({ ok: false, errors: ["Räkenskapsåret är låst"] }, 409);
  if (!data.prev) return c.json({ ok: false, errors: ["Det finns inget föregående år i appen att hämta balanser från"] }, 409);
  const ub = ubOf(data.prev);
  const { diffs } = openingCheck(data.current.ib, ub);
  if (!diffs.length) return c.json({ ok: true, changed: 0 });
  const db = c.env.DB;
  await db.batch([
    db.prepare("DELETE FROM opening_balances WHERE fiscal_year_id = ?").bind(yid),
    ...multiInsert(db, "INSERT INTO opening_balances (fiscal_year_id, account, amount_ore)", 3, [...ub].map(([a, v]) => [yid, a, v])),
    audit(db, { companyId: cid, userId: c.get("user").id, action: "ib_update", entity: "fiscal_year", entityId: yid, details: { from: data.prev.id, diffs } }),
  ]);
  return c.json({ ok: true, changed: diffs.length });
});

/** Bokför de granskade förslagen, alla i samma transaktion. */
opening.post("/:cid/years/:yid/opening", async (c) => {
  const { cid, yid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ ok: false, errors: ["Saknar behörighet"] }, 403);
  const year = await getYear(c, cid, yid);
  if (!year) return c.json({ ok: false, errors: ["Räkenskapsåret finns inte"] }, 404);
  const body = await c.req.json<{ vouchers?: NewVoucher[] }>().catch(() => ({}) as { vouchers?: NewVoucher[] });
  const list: NewVoucher[] = (body.vouchers ?? []).map((v) => ({
    date: String(v.date ?? ""),
    text: String(v.text ?? ""),
    rows: (v.rows ?? []).map((r) => ({ account: String(r.account ?? "").trim(), amount: Number(r.amount) })),
  }));
  if (!list.length) return c.json({ ok: false, errors: ["Välj minst en verifikation"] }, 422);
  const errors: string[] = [];
  for (const v of list) for (const e of await checkAgainstDb(c, cid, year, v)) errors.push(`${v.text}: ${e}`);
  if (errors.length) return c.json({ ok: false, errors }, 422);
  const inserts = list.map((v) => insertVoucher(c, cid, yid, v, "suggestion", null));
  await c.env.DB.batch([
    ...inserts.flatMap((i) => i.stmts),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "year_opening", entity: "fiscal_year", entityId: yid, details: { vouchers: inserts.map((i) => i.id) } }),
  ]);
  const ids = inserts.map((i) => i.id);
  const created = await c.env.DB.prepare(`SELECT series, number FROM vouchers WHERE id IN (${ids.map(() => "?").join(",")}) ORDER BY number`).bind(...ids).all<{ series: string; number: number }>();
  return c.json({ ok: true, refs: created.results.map((r) => `${r.series}${r.number}`) });
});
