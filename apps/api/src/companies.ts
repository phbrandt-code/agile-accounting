import { Hono, type Context, type MiddlewareHandler } from "hono";
import { isBalanceAccount, writeSie, yearResult, type SieFile } from "@aa/core";
import type { AppEnv } from "./env";
import { importSie } from "./importSie";

export const companies = new Hono<AppEnv>();

const MAX_SIE_BYTES = 20 * 1024 * 1024;

/** Kontrollerar att användaren är medlem i företaget i URL:en. */
const member: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ok = await c.env.DB.prepare("SELECT 1 FROM memberships WHERE user_id = ? AND company_id = ?")
    .bind(c.get("user").id, c.req.param("cid"))
    .first();
  if (!ok) return c.json({ error: "Företaget finns inte eller du saknar behörighet" }, 404);
  await next();
};

/** Kontrollerar att räkenskapsåret tillhör företaget. */
const yearOf = async (c: { env: AppEnv["Bindings"] }, cid: string, yid: string) =>
  c.env.DB.prepare("SELECT id, start_date, end_date, locked_at FROM fiscal_years WHERE id = ? AND company_id = ?")
    .bind(yid, cid)
    .first<{ id: string; start_date: string; end_date: string; locked_at: string | null }>();

companies.get("/", async (c) => {
  const r = await c.env.DB.prepare(
    `SELECT c.id, c.org_nr, c.name, c.form, m.role FROM companies c JOIN memberships m ON m.company_id = c.id
     WHERE m.user_id = ? ORDER BY c.name`,
  )
    .bind(c.get("user").id)
    .all();
  return c.json(r.results);
});

/**
 * Import av SIE. Skicka filen som rå body (application/octet-stream) med filnamnet i ?name=.
 * Utan företag skapas ett nytt från filens #ORGNR, eller så används ett befintligt med samma orgnr.
 */
companies.post("/import", (c) => handleImport(c, undefined));
companies.post("/:cid/import", member, (c) => handleImport(c, c.req.param("cid")));

async function handleImport(c: Context<AppEnv>, cid: string | undefined) {
  const body = new Uint8Array(await c.req.arrayBuffer());
  if (body.length === 0) return c.json({ ok: false, issues: [{ level: "error", code: "empty", message: "Tom fil" }] }, 400);
  if (body.length > MAX_SIE_BYTES) return c.json({ ok: false, issues: [{ level: "error", code: "too_large", message: "Filen är för stor" }] }, 413);
  const name = c.req.query("name") ?? "import.se";
  const result = await importSie(c.env, c.get("user"), body, name, cid);
  return c.json(result, result.ok ? 200 : 422);
}

companies.get("/:cid/years", member, async (c) => {
  const cid = c.req.param("cid");
  const years = await c.env.DB.prepare(
    `SELECT fy.id, fy.start_date, fy.end_date, fy.locked_at,
            (SELECT COUNT(*) FROM vouchers v WHERE v.fiscal_year_id = fy.id) AS voucher_count
     FROM fiscal_years fy WHERE fy.company_id = ? ORDER BY fy.start_date DESC`,
  )
    .bind(cid)
    .all<{ id: string; start_date: string; end_date: string; locked_at: string | null; voucher_count: number }>();
  const results = await c.env.DB.prepare(
    `SELECT v.fiscal_year_id AS fy, r.account, SUM(r.amount_ore) AS amount
     FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id
     WHERE v.company_id = ? AND substr(r.account, 1, 1) BETWEEN '3' AND '8' GROUP BY v.fiscal_year_id, r.account`,
  )
    .bind(cid)
    .all<{ fy: string; account: string; amount: number }>();
  return c.json(
    years.results.map((y) => {
      const m = new Map(results.results.filter((r) => r.fy === y.id).map((r) => [r.account, r.amount]));
      return { ...y, result_ore: yearResult(m) };
    }),
  );
});

companies.get("/:cid/years/:yid/vouchers", member, async (c) => {
  const { cid, yid } = c.req.param();
  if (!(await yearOf(c, cid, yid))) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const vouchers = await c.env.DB.prepare(
    `SELECT v.id, v.series, v.number, v.date, v.text, v.registered_at, v.source, v.corrects_voucher_id,
            (SELECT r.series || r.number FROM vouchers r WHERE r.corrects_voucher_id = v.id) AS corrected_by,
            (SELECT o.series || o.number FROM vouchers o WHERE o.id = v.corrects_voucher_id) AS corrects
     FROM vouchers v WHERE v.fiscal_year_id = ? ORDER BY v.series, v.number`,
  )
    .bind(yid)
    .all<{ id: string }>();
  const rows = await c.env.DB.prepare(
    `SELECT r.voucher_id, r.row_no, r.account, a.name AS account_name, r.amount_ore, r.text
     FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id
     LEFT JOIN accounts a ON a.company_id = v.company_id AND a.number = r.account
     WHERE v.fiscal_year_id = ? ORDER BY r.voucher_id, r.row_no`,
  )
    .bind(yid)
    .all<{ voucher_id: string }>();
  const files = await c.env.DB.prepare(
    `SELECT a.id, a.voucher_id, a.file_name, a.content_type FROM attachments a JOIN vouchers v ON v.id = a.voucher_id
     WHERE v.fiscal_year_id = ? ORDER BY a.file_name`,
  )
    .bind(yid)
    .all<{ id: string; voucher_id: string; file_name: string; content_type: string }>();
  const filesByVoucher = new Map<string, unknown[]>();
  for (const f of files.results) filesByVoucher.set(f.voucher_id, [...(filesByVoucher.get(f.voucher_id) ?? []), f]);
  const byVoucher = new Map<string, unknown[]>();
  for (const r of rows.results) {
    const list = byVoucher.get(r.voucher_id) ?? [];
    list.push(r);
    byVoucher.set(r.voucher_id, list);
  }
  return c.json(vouchers.results.map((v) => ({ ...v, rows: byVoucher.get(v.id) ?? [], attachments: filesByVoucher.get(v.id) ?? [] })));
});

/** Saldolista: IB, period och UB per konto, uppdelat i balans- och resultaträkning. */
companies.get("/:cid/years/:yid/balances", member, async (c) => {
  const { cid, yid } = c.req.param();
  if (!(await yearOf(c, cid, yid))) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const r = await c.env.DB.prepare(
    `WITH ib AS (SELECT account, amount_ore FROM opening_balances WHERE fiscal_year_id = ?1),
          mv AS (SELECT r.account, SUM(r.amount_ore) AS amount_ore FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id
                 WHERE v.fiscal_year_id = ?1 GROUP BY r.account),
          acc AS (SELECT account FROM ib UNION SELECT account FROM mv)
     SELECT acc.account, a.name, COALESCE(ib.amount_ore, 0) AS ib, COALESCE(mv.amount_ore, 0) AS period
     FROM acc LEFT JOIN ib ON ib.account = acc.account LEFT JOIN mv ON mv.account = acc.account
     LEFT JOIN accounts a ON a.company_id = ?2 AND a.number = acc.account
     ORDER BY acc.account`,
  )
    .bind(yid, cid)
    .all<{ account: string; name: string | null; ib: number; period: number }>();
  const balance = r.results.filter((x) => isBalanceAccount(x.account)).map((x) => ({ ...x, ub: x.ib + x.period }));
  const income = r.results.filter((x) => !isBalanceAccount(x.account)).map((x) => ({ account: x.account, name: x.name, period: x.period }));
  const result = yearResult(new Map(income.map((x) => [x.account, x.period])));
  return c.json({ balance, income, result_ore: result });
});

/** Export av ett räkenskapsår som SIE 4 (PC8). */
companies.get("/:cid/years/:yid/export.se", member, async (c) => {
  const { cid, yid } = c.req.param();
  const year = await yearOf(c, cid, yid);
  if (!year) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const db = c.env.DB;
  const company = (await db.prepare("SELECT org_nr, name FROM companies WHERE id = ?").bind(cid).first<{ org_nr: string; name: string }>())!;
  const [accounts, ib, vouchers, rows, prev] = await Promise.all([
    db.prepare("SELECT number, name, sru FROM accounts WHERE company_id = ? ORDER BY number").bind(cid).all<{ number: string; name: string; sru: string | null }>(),
    db.prepare("SELECT account, amount_ore FROM opening_balances WHERE fiscal_year_id = ? ORDER BY account").bind(yid).all<{ account: string; amount_ore: number }>(),
    db.prepare("SELECT id, series, number, date, text, registered_at FROM vouchers WHERE fiscal_year_id = ? ORDER BY series, number").bind(yid).all<{
      id: string; series: string; number: number; date: string; text: string; registered_at: string;
    }>(),
    db.prepare(
      "SELECT r.voucher_id, r.account, r.amount_ore, r.text, r.quantity, r.objects FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id WHERE v.fiscal_year_id = ? ORDER BY r.voucher_id, r.row_no",
    )
      .bind(yid)
      .all<{ voucher_id: string; account: string; amount_ore: number; text: string | null; quantity: number | null; objects: string | null }>(),
    db.prepare("SELECT start_date, end_date FROM fiscal_years WHERE company_id = ? AND end_date < ? ORDER BY end_date DESC LIMIT 1")
      .bind(cid, year.start_date)
      .first<{ start_date: string; end_date: string }>(),
  ]);

  const movements = new Map<string, number>();
  for (const r of rows.results) movements.set(r.account, (movements.get(r.account) ?? 0) + r.amount_ore);
  const ibMap = new Map(ib.results.map((r) => [r.account, r.amount_ore]));
  const ub = new Map<string, number>();
  for (const [a, v] of ibMap) ub.set(a, v);
  for (const [a, v] of movements) if (isBalanceAccount(a)) ub.set(a, (ub.get(a) ?? 0) + v);

  const rowsByVoucher = new Map<string, typeof rows.results>();
  for (const r of rows.results) rowsByVoucher.set(r.voucher_id, [...(rowsByVoucher.get(r.voucher_id) ?? []), r]);

  const file: SieFile = {
    sieType: 4,
    orgNr: company.org_nr,
    companyName: company.name,
    chartType: "BAS2014",
    years: [{ index: 0, start: year.start_date, end: year.end_date }, ...(prev ? [{ index: -1, start: prev.start_date, end: prev.end_date }] : [])],
    accounts: new Map(accounts.results.map((a) => [a.number, { number: a.number, name: a.name, ...(a.sru ? { sru: a.sru } : {}) }])),
    openingBalances: ib.results.map((r) => ({ yearIndex: 0, account: r.account, amount: r.amount_ore })),
    closingBalances: [...ub].filter(([, v]) => v !== 0).sort(([a], [b]) => a.localeCompare(b)).map(([account, amount]) => ({ yearIndex: 0, account, amount })),
    results: [...movements].filter(([a]) => !isBalanceAccount(a)).sort(([a], [b]) => a.localeCompare(b)).map(([account, amount]) => ({ yearIndex: 0, account, amount })),
    vouchers: vouchers.results.map((v) => ({
      series: v.series,
      number: String(v.number),
      date: v.date,
      text: v.text,
      registeredAt: v.registered_at,
      line: 0,
      supplementaryRows: [],
      rows: (rowsByVoucher.get(v.id) ?? []).map((r) => ({
        account: r.account,
        amount: r.amount_ore,
        objects: r.objects ? (JSON.parse(r.objects) as Array<[string, string]>) : [],
        ...(r.text ? { text: r.text } : {}),
        ...(r.quantity !== null ? { quantity: r.quantity } : {}),
      })),
    })),
    unknownTags: new Map(),
    warnings: [],
  };
  const bytes = writeSie(file);
  const fname = `${company.org_nr.replace(/\D/g, "")}_${year.start_date.slice(0, 4)}.se`;
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${fname}"` },
  });
});

companies.get("/:cid/audit", member, async (c) => {
  const r = await c.env.DB.prepare("SELECT at, action, entity, entity_id, details FROM audit_log WHERE company_id = ? ORDER BY id DESC LIMIT 200")
    .bind(c.req.param("cid"))
    .all();
  return c.json(r.results);
});
