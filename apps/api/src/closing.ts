import { Hono, type Context } from "hono";
import {
  activeVouchers, closingBalances, closingSteps, encodeLatin1, isVatSettlement, NE_INPUTS, neFormCode, neReport, neSruFields, sruBlanketter, sruInfo,
  type ClosingVoucher, type NeInputs, type NeResult,
} from "@aa/core";
import { canWrite, getYear, role } from "./bookkeeping";
import type { AppEnv } from "./env";
import { audit } from "./util";

/** Årsbokslut: bokslutssteg efter tidigare års mönster, NE-bilaga och SRU-filer. */
export const closing = new Hono<AppEnv>();

interface Contact { name?: string; address?: string; postalCode?: string; city?: string }
interface YearData { id: string; start: string; end: string; locked: boolean; opening: Map<string, number>; vouchers: ClosingVoucher[]; inputs: NeInputs; contact: Contact; saved: string | null }

/** Läser alla år för företaget, så att underskott (R48 → R24) och egenavgifter (R43 → R40) kan föras vidare år för år. */
async function loadCompany(c: Context<AppEnv>, cid: string) {
  const db = c.env.DB;
  const [years, ib, rows, returns, accounts, company] = await Promise.all([
    db.prepare("SELECT id, start_date, end_date, locked_at FROM fiscal_years WHERE company_id = ? ORDER BY start_date").bind(cid).all<{ id: string; start_date: string; end_date: string; locked_at: string | null }>(),
    db.prepare("SELECT ob.fiscal_year_id, ob.account, ob.amount_ore FROM opening_balances ob JOIN fiscal_years fy ON fy.id = ob.fiscal_year_id WHERE fy.company_id = ?").bind(cid).all<{ fiscal_year_id: string; account: string; amount_ore: number }>(),
    db
      .prepare(
        `SELECT v.id, v.fiscal_year_id, v.series, v.number, v.date, v.text, v.corrects_voucher_id, r.account, r.amount_ore
         FROM vouchers v JOIN voucher_rows r ON r.voucher_id = v.id WHERE v.company_id = ? ORDER BY v.date, v.series, v.number, r.row_no`,
      )
      .bind(cid)
      .all<{ id: string; fiscal_year_id: string; series: string; number: number; date: string; text: string; corrects_voucher_id: string | null; account: string; amount_ore: number }>(),
    db.prepare("SELECT fiscal_year_id, inputs, contact, updated_at FROM tax_returns WHERE company_id = ?").bind(cid).all<{ fiscal_year_id: string; inputs: string; contact: string; updated_at: string }>(),
    db.prepare("SELECT number, name FROM accounts WHERE company_id = ?").bind(cid).all<{ number: string; name: string }>(),
    db.prepare("SELECT org_nr, name FROM companies WHERE id = ?").bind(cid).first<{ org_nr: string; name: string }>(),
  ]);
  const byYear = new Map<string, YearData>();
  for (const y of years.results) byYear.set(y.id, { id: y.id, start: y.start_date, end: y.end_date, locked: !!y.locked_at, opening: new Map(), vouchers: [], inputs: {}, contact: {}, saved: null });
  for (const b of ib.results) byYear.get(b.fiscal_year_id)?.opening.set(b.account, b.amount_ore);
  const vmap = new Map<string, ClosingVoucher>();
  for (const r of rows.results) {
    let v = vmap.get(r.id);
    if (!v) {
      v = { id: r.id, ref: `${r.series}${r.number}`, date: r.date, text: r.text, corrects: r.corrects_voucher_id, rows: [] };
      vmap.set(r.id, v);
      byYear.get(r.fiscal_year_id)?.vouchers.push(v);
    }
    v.rows.push({ account: r.account, amount: r.amount_ore });
  }
  for (const t of returns.results) {
    const y = byYear.get(t.fiscal_year_id);
    if (y) Object.assign(y, { inputs: JSON.parse(t.inputs), contact: JSON.parse(t.contact), saved: t.updated_at });
  }
  return { years: [...byYear.values()], names: new Map(accounts.results.map((a) => [a.number, a.name])), company: company! };
}

/** NE för ett år. Förra årets underskott och schablonavdrag förs in som förval om året inte har sparade värden. */
function neChain(data: Awaited<ReturnType<typeof loadCompany>>, yid: string) {
  let prev: NeResult | null = null;
  for (const y of data.years) {
    const movements = new Map<string, number>();
    for (const v of y.vouchers) for (const r of v.rows) movements.set(r.account, (movements.get(r.account) ?? 0) + r.amount);
    const defaults: NeInputs = { R24: prev?.fields.R48 ?? 0, R40: prev?.fields.R43 ?? 0 };
    const inputs: NeInputs = { ...defaults, ...y.inputs };
    const ne = neReport(closingBalances(y.opening, movements), movements, data.names, inputs);
    if (y.id === yid) return { year: y, ne, inputs, defaults, prevYear: data.years[data.years.indexOf(y) - 1] ?? null, movements };
    prev = ne;
  }
  return null;
}

closing.get("/:cid/years/:yid/closing", async (c) => {
  const { cid, yid } = c.req.param();
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const data = await loadCompany(c, cid);
  const r = neChain(data, yid);
  if (!r) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const { year, ne, inputs, defaults, prevYear } = r;
  const steps = closingSteps({ start: year.start, end: year.end, opening: year.opening, vouchers: year.vouchers, previous: prevYear?.vouchers ?? [] });
  const vatDone = activeVouchers(year.vouchers).filter((v) => isVatSettlement(v.rows)).at(-1) ?? null;
  // Kontaktuppgifter: årets sparade, annars senast sparade för företaget.
  const contact = Object.keys(year.contact).length ? year.contact : [...data.years].reverse().find((y) => Object.keys(y.contact).length)?.contact ?? { name: data.company.name };
  const names = (rows: { account: string; amount: number }[]) => rows.map((x) => ({ ...x, name: data.names.get(x.account) ?? "" }));
  return c.json({
    start: year.start,
    end: year.end,
    locked: year.locked,
    vat: { done: vatDone && { ref: vatDone.ref, text: vatDone.text } },
    steps: steps.map((s) => ({ ...s, rows: names(s.rows) })),
    ne: { fields: ne.fields, accounts: ne.accounts, warnings: ne.warnings },
    inputs,
    saved: year.inputs,
    defaults,
    savedAt: year.saved,
    contact,
    form: neFormCode(year.end),
    orgNr: data.company.org_nr,
  });
});

closing.put("/:cid/years/:yid/ne", async (c) => {
  const { cid, yid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  if (!(await getYear(c, cid, yid))) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const body = await c.req.json<{ inputs?: Record<string, unknown>; contact?: Contact }>();
  const inputs: NeInputs = {};
  const errors: string[] = [];
  for (const k of NE_INPUTS) {
    const v = body.inputs?.[k];
    if (v === undefined || v === null || v === "") continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) errors.push(`${k}: ange hela kronor, 0 eller mer`);
    else inputs[k] = n;
  }
  const contact: Contact = {};
  for (const k of ["name", "address", "postalCode", "city"] as const) {
    const v = body.contact?.[k];
    if (typeof v === "string" && v.trim()) contact[k] = v.trim().slice(0, 100);
  }
  if (contact.postalCode && !/^\d{3}\s?\d{2}$/.test(contact.postalCode)) errors.push("Postnummer ska vara fem siffror");
  if (errors.length) return c.json({ error: errors.join(". "), errors }, 422);
  const db = c.env.DB;
  await db.batch([
    db
      .prepare(
        `INSERT INTO tax_returns (fiscal_year_id, company_id, inputs, contact, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT (fiscal_year_id) DO UPDATE SET inputs = excluded.inputs, contact = excluded.contact, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      )
      .bind(yid, cid, JSON.stringify(inputs), JSON.stringify(contact), c.get("user").id),
    audit(db, { companyId: cid, userId: c.get("user").id, action: "ne_save", entity: "fiscal_year", entityId: yid, details: { inputs, contact: Object.keys(contact) } }),
  ]);
  return c.json({ ok: true });
});

/** SRU-filerna för Skatteverkets Filöverföring. Båda filerna laddas upp tillsammans. */
closing.get("/:cid/years/:yid/sru/:file{INFO\\.SRU|BLANKETTER\\.SRU}", async (c) => {
  const { cid, yid, file } = c.req.param();
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const data = await loadCompany(c, cid);
  const r = neChain(data, yid);
  if (!r) return c.json({ error: "Räkenskapsåret finns inte" }, 404);
  const contact = Object.keys(r.year.contact).length ? r.year.contact : [...data.years].reverse().find((y) => Object.keys(y.contact).length)?.contact ?? {};
  const now = new Date();
  let text: string;
  try {
    if (file === "INFO.SRU") {
      if (!contact.postalCode || !contact.city) return c.json({ error: "Fyll i namn, postnummer och postort under Uppgifter för filen och spara först" }, 422);
      text = sruInfo({ id: data.company.org_nr, name: contact.name || data.company.name, address: contact.address, postalCode: contact.postalCode, city: contact.city }, now);
    } else {
      text = sruBlanketter([{ form: neFormCode(r.year.end), id: data.company.org_nr, fields: neSruFields(r.ne.fields, r.year.start, r.year.end) }], now);
    }
  } catch (e) {
    return c.json({ error: (e as Error).message }, 422);
  }
  await c.env.DB.batch([audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "sru_export", entity: "fiscal_year", entityId: yid, details: { file } })]);
  return new Response(encodeLatin1(text) as Uint8Array<ArrayBuffer>, {
    headers: { "Content-Type": "text/plain; charset=ISO-8859-1", "Content-Disposition": `attachment; filename="${file}"` },
  });
});
