import { Hono, type Context } from "hono";
import { isVatSettlement, VAT_BOX_NAMES, vatPeriodText, vatReport, vatSettlementRows, vatXml } from "@aa/core";
import { canWrite, checkAgainstDb, getYear, insertVoucher, role, type YearRow } from "./bookkeeping";
import type { AppEnv } from "./env";

/** Momsrapport för en period i ett räkenskapsår, bokföring av momsredovisningen och fil till Skatteverket. */
export const vat = new Hono<AppEnv>();

const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));

interface VRow { id: string; series: string; number: number; date: string; text: string; corrects_voucher_id: string | null; account: string; amount_ore: number }

async function compute(c: Context<AppEnv>, cid: string, year: YearRow) {
  const from = c.req.query("from") ?? year.start_date;
  const to = c.req.query("to") ?? year.end_date;
  if (!isDate(from) || !isDate(to) || from > to || from < year.start_date || to > year.end_date) return { error: "Perioden måste ligga inom räkenskapsåret" } as const;
  const db = c.env.DB;
  const [rows, accounts, lastRefund] = await Promise.all([
    db
      .prepare(
        `SELECT v.id, v.series, v.number, v.date, v.text, v.corrects_voucher_id, r.account, r.amount_ore
         FROM vouchers v JOIN voucher_rows r ON r.voucher_id = v.id
         WHERE v.fiscal_year_id = ? AND v.date BETWEEN ? AND ? ORDER BY v.date, v.number, r.row_no`,
      )
      .bind(year.id, from, to)
      .all<VRow>(),
    db.prepare("SELECT number, name FROM accounts WHERE company_id = ?").bind(cid).all<{ number: string; name: string }>(),
    // Moms att få tillbaka bokförs på samma konto som senast (1650 eller 2650).
    db
      .prepare(
        `SELECT r.account FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id
         WHERE v.company_id = ? AND r.account IN ('1650', '2650') AND r.amount_ore > 0
           AND EXISTS (SELECT 1 FROM voucher_rows x WHERE x.voucher_id = v.id AND x.account = '2640')
         ORDER BY v.date DESC LIMIT 1`,
      )
      .bind(cid)
      .first<{ account: string }>(),
  ]);

  const vouchers = new Map<string, { id: string; ref: string; date: string; text: string; corrects: string | null; rows: { account: string; amount: number }[] }>();
  for (const r of rows.results) {
    const v = vouchers.get(r.id) ?? { id: r.id, ref: `${r.series}${r.number}`, date: r.date, text: r.text, corrects: r.corrects_voucher_id, rows: [] };
    v.rows.push({ account: r.account, amount: r.amount_ore });
    vouchers.set(r.id, v);
  }
  const all = [...vouchers.values()];
  const settlements = all.filter((v) => isVatSettlement(v.rows));
  // Momsredovisningar som inte är annullerade (annulleringen kan vara länkad eller bara stå i texten, som i importerade filer).
  const annulled = new Set<string>();
  for (const v of all) {
    if (v.corrects) annulled.add(v.corrects);
    const m = /^Annullering (?:av )?([A-ZÅÄÖ]{1,3}\d+)/.exec(v.text);
    if (m) annulled.add(all.find((x) => x.ref === m[1])?.id ?? "");
  }
  const settled = settlements.filter((v) => !annulled.has(v.id) && !v.corrects && !v.text.startsWith("Annullering")).map(({ id, ref, date, text }) => ({ id, ref, date, text }));

  const report = vatReport(all.filter((v) => !isVatSettlement(v.rows)).flatMap((v) => v.rows));
  // Moms som finns kvar på momskontona trots att perioden är redovisad (bokförd efter momsredovisningen).
  const unsettled = settled.length ? [...vatReport(all.flatMap((v) => v.rows)).vatBalances].map(([account, amount]) => ({ account, amount })) : [];
  const names = new Map(accounts.results.map((a) => [a.number, a.name]));
  const refund = lastRefund?.account ?? "2650";
  return {
    from,
    to,
    period: to.slice(0, 4) + to.slice(5, 7),
    report,
    settled,
    unsettled,
    refund,
    preview: vatSettlementRows(report, refund).map((r) => ({ ...r, name: names.get(r.account) ?? "" })),
    accounts: report.accounts.map((a) => ({ ...a, name: names.get(a.account) ?? "" })),
  };
}

vat.get("/:cid/years/:yid/vat", async (c) => {
  const { cid, yid } = c.req.param();
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const year = await getYear(c, cid, yid);
  if (!year) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const r = await compute(c, cid, year);
  if ("error" in r) return c.json(r, 422);
  return c.json({
    from: r.from, to: r.to, period: r.period, periodText: vatPeriodText(r.from, r.to),
    boxes: r.report.boxes, exact: r.report.exact, names: VAT_BOX_NAMES,
    accounts: r.accounts, settled: r.settled, unsettled: r.unsettled, preview: r.preview, locked: !!year.locked_at,
  });
});

/** Bokför momsredovisningen: momskontona förs över till 2650 (eller 1650), öresskillnad till 3740. */
vat.post("/:cid/years/:yid/vat/settle", async (c) => {
  const { cid, yid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ ok: false, errors: ["Saknar behörighet"] }, 403);
  const year = await getYear(c, cid, yid);
  if (!year) return c.json({ ok: false, errors: ["Räkenskapsåret finns inte"] }, 404);
  const r = await compute(c, cid, year);
  if ("error" in r) return c.json({ ok: false, errors: [r.error] }, 422);
  if (r.settled.length) return c.json({ ok: false, errors: [`Momsen för perioden är redan bokförd i ${r.settled.map((s) => s.ref).join(", ")}`] }, 409);
  const draft = { date: r.to, text: `Momsredovisning: ${vatPeriodText(r.from, r.to)}`, rows: r.preview.map(({ account, amount }) => ({ account, amount })) };
  if (draft.rows.length < 2) return c.json({ ok: false, errors: ["Det finns ingen moms att redovisa för perioden"] }, 422);
  const errors = await checkAgainstDb(c, cid, year, draft);
  if (errors.length) return c.json({ ok: false, errors }, 422);
  const { id, stmts } = insertVoucher(c, cid, yid, draft, "manual", null);
  await c.env.DB.batch(stmts);
  const created = await c.env.DB.prepare("SELECT series, number FROM vouchers WHERE id = ?").bind(id).first<{ series: string; number: number }>();
  return c.json({ ok: true, id, series: created!.series, number: created!.number, tax: r.report.boxes["49"] });
});

/** Fil för Skatteverkets e-tjänst Momsdeklaration (Lämna momsdeklaration via fil). */
vat.get("/:cid/years/:yid/vat.xml", async (c) => {
  const { cid, yid } = c.req.param();
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const year = await getYear(c, cid, yid);
  if (!year) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const r = await compute(c, cid, year);
  if ("error" in r) return c.json(r, 422);
  const company = (await c.env.DB.prepare("SELECT org_nr FROM companies WHERE id = ?").bind(cid).first<{ org_nr: string }>())!;
  const xml = vatXml(company.org_nr, r.period, r.report.boxes);
  return new Response(xml, {
    headers: {
      "Content-Type": "application/xml; charset=ISO-8859-1",
      "Content-Disposition": `attachment; filename="momsdeklaration-${r.period}.xml"`,
    },
  });
});
