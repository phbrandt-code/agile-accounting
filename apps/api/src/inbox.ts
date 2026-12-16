import Anthropic from "@anthropic-ai/sdk";
import { checkBasedOn, checkRows, sniHint, historyDigest, kronorToOre, paymentAccountFor, SOURCES, suggestionRows, TEMPLATE_ACCOUNT_NAMES, templateById, templateCatalog, type HistoryVoucher, type Source } from "@aa/core";
import { Hono } from "hono";
import { canInterpret, InterpretError, interpretDocument, type Interpretation, type Proposal } from "./ai";
import { store } from "./attachments";
import { lookupScb, type ScbResult } from "./scb";
import { canWrite, checkAgainstDb, insertVoucher, role, type NewVoucher, type YearRow } from "./bookkeeping";
import type { AppEnv, Env } from "./env";
import { audit, newId, sha256Hex } from "./util";

/**
 * Kö med underlag som väntar på bokföring.
 * Flöde: ladda upp (fil eller kamera) -> tolkning med Claude -> granska uppgifterna -> bokför förslaget
 * (eller koppla till en befintlig verifikation, eller avvisa).
 */
export const inbox = new Hono<AppEnv>();

interface ItemRow {
  id: string;
  attachment_id: string;
  status: "open" | "posted" | "linked" | "rejected";
  interpret_status: "pending" | "running" | "done" | "failed" | "skipped";
  interpret_error: string | null;
  interpreted_at: string | null;
  doc_type: string | null;
  doc_date: string | null;
  supplier: string | null;
  invoice_no: string | null;
  description: string | null;
  currency: string | null;
  total_ore: number | null;
  vat_ore: number | null;
  interpretation: string | null;
  voucher_id: string | null;
  reject_reason: string | null;
  created_at: string;
  file_name: string;
  content_type: string;
  voucher_ref: string | null;
}

const ITEM_SELECT = `SELECT i.*, a.file_name, a.content_type,
  (SELECT v.series || v.number || ' (' || substr(v.date, 1, 4) || ')' FROM vouchers v WHERE v.id = i.voucher_id) AS voucher_ref
  FROM inbox_items i JOIN attachments a ON a.id = i.attachment_id`;

const getItem = (db: D1Database, cid: string, iid: string) => db.prepare(`${ITEM_SELECT} WHERE i.id = ? AND i.company_id = ?`).bind(iid, cid).first<ItemRow>();

const view = (r: ItemRow) => {
  const { interpretation, ...rest } = r;
  return { ...rest, interpretation: interpretation ? (JSON.parse(interpretation) as Interpretation) : null };
};

/** Kön, i datumordning (underlagets datum, annars uppladdningsdatum). */
inbox.get("/:cid/inbox", async (c) => {
  const cid = c.req.param("cid");
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const status = c.req.query("status") ?? "open";
  const r = await c.env.DB.prepare(`${ITEM_SELECT} WHERE i.company_id = ? AND i.status = ? ORDER BY COALESCE(i.doc_date, substr(i.created_at, 1, 10)), i.created_at LIMIT 500`)
    .bind(cid, status)
    .all<ItemRow>();
  return c.json(r.results.map(view));
});

/** Lägg ett underlag i kön. Body = filen, ?name=filnamn. */
inbox.post("/:cid/inbox", async (c) => {
  const cid = c.req.param("cid");
  if (!canWrite(await role(c, cid))) return c.json({ ok: false, message: "Saknar behörighet" }, 403);
  const name = c.req.query("name") ?? "underlag";
  const bytes = new Uint8Array(await c.req.arrayBuffer());

  // Samma fil som redan finns på en verifikation är nästan alltid en dubblett.
  const sha = await sha256Hex(bytes);
  const onVoucher = await c.env.DB.prepare(
    `SELECT v.series || v.number || ' ' || v.date AS ref FROM attachments a JOIN vouchers v ON v.id = a.voucher_id WHERE a.company_id = ? AND a.sha256 = ? LIMIT 1`,
  )
    .bind(cid, sha)
    .first<{ ref: string }>();
  if (onVoucher) return c.json({ ok: false, message: `${name} finns redan som underlag till ${onVoucher.ref}` }, 409);

  const r = await store(c, cid, null, name, bytes);
  if (!r.ok) return c.json(r, r.status as 400);
  const existing = await c.env.DB.prepare("SELECT id FROM inbox_items WHERE attachment_id = ?").bind(r.id).first<{ id: string }>();
  if (existing) return c.json({ ok: true, id: existing.id, duplicate: true });
  const id = newId();
  const type = (await c.env.DB.prepare("SELECT content_type FROM attachments WHERE id = ?").bind(r.id).first<{ content_type: string }>())!.content_type;
  const interpret = c.env.ANTHROPIC_API_KEY && canInterpret(type) ? "pending" : "skipped";
  const why = !c.env.ANTHROPIC_API_KEY ? "Ingen API-nyckel för Claude är inlagd. Fyll i uppgifterna själv." : interpret === "skipped" ? "Filtypen kan inte tolkas automatiskt. Fyll i uppgifterna själv." : null;
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO inbox_items (id, company_id, attachment_id, interpret_status, interpret_error, created_by) VALUES (?, ?, ?, ?, ?, ?)").bind(
      id, cid, r.id, interpret, why, c.get("user").id,
    ),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "inbox_add", entity: "inbox_item", entityId: id, details: { name, attachmentId: r.id } }),
  ]);
  return c.json({ ok: true, id, duplicate: false });
});

inbox.get("/:cid/inbox/:iid", async (c) => {
  const { cid, iid } = c.req.param();
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const item = await getItem(c.env.DB, cid, iid);
  if (!item) return c.json({ error: "Finns inte" }, 404);
  // Granskade värden från formuläret kan skickas med för att söka befintliga verifikationer.
  const total = Number(c.req.query("total_ore"));
  const date = validDate(c.req.query("date") ?? null);
  const probe = { ...item, total_ore: Number.isInteger(total) && total > 0 ? total : item.total_ore, doc_date: date ?? item.doc_date };
  return c.json({ ...view(item), matches: await findMatches(c.env.DB, cid, probe) });
});

/** Möjliga befintliga verifikationer med samma belopp och närliggande datum (underlaget kan redan vara bokfört). */
async function findMatches(db: D1Database, cid: string, item: ItemRow) {
  if (!item.total_ore) return [];
  const from = item.doc_date ? shiftDate(item.doc_date, -20) : "0000-01-01";
  const to = item.doc_date ? shiftDate(item.doc_date, 75) : "9999-12-31";
  const r = await db
    .prepare(
      `SELECT v.id, v.series, v.number, v.date, v.text, substr(fy.start_date, 1, 4) AS year,
              (SELECT COUNT(*) FROM attachments a WHERE a.voucher_id = v.id) AS attachment_count
       FROM vouchers v JOIN fiscal_years fy ON fy.id = v.fiscal_year_id
       WHERE v.company_id = ? AND v.date BETWEEN ? AND ?
         AND EXISTS (SELECT 1 FROM voucher_rows r WHERE r.voucher_id = v.id AND abs(r.amount_ore) = ?)
         AND NOT EXISTS (SELECT 1 FROM vouchers x WHERE x.corrects_voucher_id = v.id)
       ORDER BY abs(julianday(v.date) - julianday(?)) LIMIT 5`,
    )
    .bind(cid, from, to, item.total_ore, item.doc_date ?? to)
    .all<{ id: string; series: string; number: number; date: string; text: string; year: string; attachment_count: number }>();
  return r.results;
}

const shiftDate = (iso: string, days: number) => new Date(Date.parse(iso) + days * 864e5).toISOString().slice(0, 10);

/**
 * Tolkar underlaget med Claude och sparar uppgifter och förslag. Anropas av webbappen för varje underlag
 * som väntar, så att tolkningen sker medan användaren tittar på kön.
 */
inbox.post("/:cid/inbox/:iid/interpret", async (c) => {
  const { cid, iid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const item = await getItem(c.env.DB, cid, iid);
  if (!item || item.status !== "open") return c.json({ error: "Finns inte eller är redan bokfört" }, 404);
  if (!c.env.ANTHROPIC_API_KEY) return c.json({ error: "Ingen API-nyckel för Claude är inlagd (ANTHROPIC_API_KEY)" }, 503);
  if (!canInterpret(item.content_type)) return c.json({ error: "Claude kan inte läsa den här filtypen. Fyll i uppgifterna själv." }, 422);
  // Hoppa över om en annan flik redan tolkar (en tolkning som hängt sig i mer än 3 minuter får göras om).
  const claim = await c.env.DB.prepare(
    `UPDATE inbox_items SET interpret_status = 'running', interpret_error = NULL, interpreted_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ? AND status = 'open' AND (interpret_status <> 'running' OR interpreted_at < datetime('now', '-3 minutes'))`,
  )
    .bind(iid)
    .run();
  if (!claim.meta.changes) return c.json({ ok: true, running: true });
  await runInterpretation(c.env, cid, iid, c.get("user").id);
  const after = (await getItem(c.env.DB, cid, iid))!;
  return c.json({ ok: after.interpret_status === "done", item: view(after) });
});

async function runInterpretation(env: Env, cid: string, iid: string, userId: string) {
  const db = env.DB;
  const fail = (msg: string) =>
    db.prepare("UPDATE inbox_items SET interpret_status = 'failed', interpret_error = ?, updated_at = datetime('now') WHERE id = ? AND status = 'open'").bind(msg, iid).run();
  try {
    const item = (await getItem(db, cid, iid))!;
    const a = (await db.prepare("SELECT r2_key, content_type, file_name FROM attachments WHERE id = ?").bind(item.attachment_id).first<{ r2_key: string; content_type: string; file_name: string }>())!;
    const obj = await env.FILES.get(a.r2_key);
    if (!obj) return void (await fail("Filen saknas i lagringen"));
    const [company, accounts, history] = await Promise.all([
      db.prepare("SELECT name, form FROM companies WHERE id = ?").bind(cid).first<{ name: string; form: string }>(),
      db
        .prepare(
          `SELECT a.number, a.name FROM accounts a WHERE a.company_id = ?
           AND EXISTS (SELECT 1 FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id WHERE v.company_id = a.company_id AND r.account = a.number)
           ORDER BY a.number`,
        )
        .bind(cid)
        .all<{ number: string; name: string }>(),
      loadHistory(db, cid),
    ]);
    const result = await interpretDocument(
      env.ANTHROPIC_API_KEY!,
      { bytes: new Uint8Array(await obj.arrayBuffer()), contentType: a.content_type, name: a.file_name },
      { companyName: company?.name ?? "", companyForm: company?.form ?? "EF", accounts: accounts.results.map((x) => `${x.number} ${x.name}`).join("\n"), history: historyDigest(history), templates: templateCatalog() },
      env.ANTHROPIC_BASE_URL,
    );
    const sek = !result.currency || result.currency.toUpperCase() === "SEK";
    const total = result.total_sek ?? (sek ? result.total : null);
    const vat = sek ? result.vat_total : null;
    const scb = await lookupScb(env, result.supplier_orgnr).catch((e) => (console.error("scb", e), null));
    result.proposal = makeProposal(result, history, total == null ? null : kronorToOre(total), vat == null ? null : kronorToOre(vat), scb);
    await db.batch([
      db
        .prepare(
          `UPDATE inbox_items SET interpret_status = 'done', interpret_error = NULL, interpreted_at = datetime('now'), updated_at = datetime('now'),
             doc_type = ?, doc_date = ?, supplier = ?, invoice_no = ?, description = ?, currency = ?, total_ore = ?, vat_ore = ?, interpretation = ?
           WHERE id = ? AND status = 'open'`,
        )
        .bind(
          result.document_type, validDate(result.date), result.supplier, result.invoice_number, result.description, result.currency,
          total == null ? null : kronorToOre(total), vat == null ? null : kronorToOre(vat), JSON.stringify(result), iid,
        ),
      audit(db, { companyId: cid, userId, action: "inbox_interpret", entity: "inbox_item", entityId: iid, details: { supplier: result.supplier, basedOn: result.suggestion.based_on } }),
    ]);
  } catch (e) {
    console.error("interpret", e);
    const msg =
      e instanceof InterpretError ? e.message
      : e instanceof Anthropic.AuthenticationError ? "API-nyckeln för Claude godtogs inte. Kontrollera ANTHROPIC_API_KEY."
      : e instanceof Anthropic.RateLimitError ? "För många anrop till Claude just nu. Försök igen om en stund."
      : e instanceof Anthropic.APIError ? `Claude svarade med fel (${e.status ?? "nätverk"}). Försök igen.`
      : "Tolkningen misslyckades. Försök igen.";
    await fail(msg);
  }
}

/**
 * Varifrån förslaget kommer: egen historik, händelsemall (raderna räknas av regelmotorn i webbappen)
 * eller bara Claudes bedömning. Förslag som inte kommer från en mall kontrolleras mot reglerna.
 */
function makeProposal(r: Interpretation, history: HistoryVoucher[], total: number | null, vat: number | null, scb: ScbResult | null = null): Proposal {
  const company = scb && "sni" in scb ? scb : null;
  const hint = sniHint(company?.sni[0]);
  // Valde Claude ingen mall men branschen pekar ut en enda, används den.
  // Hänvisningen till en tidigare verifikation godtas bara om den finns (underlaget kan försöka styra förslaget).
  const basedOn = checkBasedOn(r.suggestion.based_on, suggestionRows(r.suggestion.rows), history);
  if (!basedOn.valid) r.suggestion.based_on = null;
  let template = templateById(r.template_id);
  if (!template && !r.suggestion.based_on && hint?.templates.length === 1) template = templateById(hint.templates[0]);
  const level: Proposal["level"] = r.suggestion.based_on ? "history" : template ? "template" : "ai";
  const sources: Source[] = [...(template?.sources ?? [])];
  let checks: string[] = [...basedOn.warnings];
  if (level !== "template") {
    const c = checkRows(suggestionRows(r.suggestion.rows), { date: r.date ?? new Date().toISOString().slice(0, 10), total: total ?? 0, vat, sellerCountry: r.seller_country });
    checks.push(...c.warnings);
    for (const s of c.sources) if (!sources.some((x) => x.url === s.url)) sources.push(s);
  }
  if (!sources.some((x) => x.url === SOURCES.bas.url)) sources.push(SOURCES.bas);
  if (hint && template && hint.templates.length && !hint.templates.includes(template.id)) {
    const names = hint.templates.map((id) => templateById(id)?.name).filter(Boolean).join(" eller ");
    checks.push(`SCB anger branschen ${hint.text} (SNI ${hint.code}), som brukar passa ${names}. Kontrollera att mallen stämmer.`);
  }
  if (company) sources.push({ title: "SCB: Företagsregistret", url: "https://www.scb.se/vara-tjanster/bestall-data-och-statistik/foretagsregistret/" });
  return {
    sni: hint ? { code: hint.code, text: hint.text, name: company?.name ?? null } : null,
    sni_error: scb && "error" in scb ? scb.error : null,
    level,
    template_id: template?.id ?? null,
    payment_account: paymentAccountFor(r.payment, history),
    seller_country: r.seller_country,
    persons: r.persons != null && r.persons > 0 ? Math.floor(r.persons) : null,
    checks,
    sources,
  };
}

export const validDate = (d: string | null) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : null);

/** De senaste 300 verifikationerna med rader, utan annulleringar och annullerade verifikationer. */
export async function loadHistory(db: D1Database, cid: string): Promise<HistoryVoucher[]> {
  const where = `v.company_id = ? AND v.corrects_voucher_id IS NULL AND v.text NOT LIKE 'Annullering%'
    AND NOT EXISTS (SELECT 1 FROM vouchers x WHERE x.corrects_voucher_id = v.id)`;
  const [vs, rows] = await Promise.all([
    db
      .prepare(
        `SELECT v.id, substr(fy.start_date, 1, 4) || ' ' || v.series || v.number AS ref, v.date, v.text,
                (SELECT i.supplier FROM inbox_items i WHERE i.voucher_id = v.id) AS supplier
         FROM vouchers v JOIN fiscal_years fy ON fy.id = v.fiscal_year_id WHERE ${where} ORDER BY v.date DESC, v.number DESC LIMIT 300`,
      )
      .bind(cid)
      .all<{ id: string; ref: string; date: string; text: string; supplier: string | null }>(),
    db
      .prepare(
        `SELECT r.voucher_id, r.account, r.amount_ore FROM voucher_rows r WHERE r.voucher_id IN
           (SELECT v.id FROM vouchers v WHERE ${where} ORDER BY v.date DESC, v.number DESC LIMIT 300) ORDER BY r.voucher_id, r.row_no`,
      )
      .bind(cid)
      .all<{ voucher_id: string; account: string; amount_ore: number }>(),
  ]);
  const byVoucher = new Map<string, { account: string; amount: number }[]>();
  for (const r of rows.results) (byVoucher.get(r.voucher_id) ?? byVoucher.set(r.voucher_id, []).get(r.voucher_id)!).push({ account: r.account, amount: r.amount_ore });
  return vs.results.map((v) => ({ ref: v.ref, date: v.date, text: v.text, supplier: v.supplier, rows: byVoucher.get(v.id) ?? [] }));
}

interface Reviewed { doc_date?: string | null; supplier?: string | null; invoice_no?: string | null; description?: string | null; total_ore?: number | null; vat_ore?: number | null }

const reviewedValues = (r: Reviewed | undefined, item: ItemRow) => [
  validDate(r?.doc_date ?? item.doc_date),
  r?.supplier?.trim() || item.supplier,
  r?.invoice_no?.trim() || item.invoice_no,
  r?.description?.trim() || item.description,
  Number.isInteger(r?.total_ore) ? r!.total_ore! : item.total_ore,
  Number.isInteger(r?.vat_ore) ? r!.vat_ore! : item.vat_ore,
];

/** Bokför underlaget: ny verifikation, underlaget kopplas till den och raden i kön stängs, allt i en transaktion. */
inbox.post("/:cid/inbox/:iid/post", async (c) => {
  const { cid, iid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ ok: false, errors: ["Saknar behörighet"] }, 403);
  const item = await getItem(c.env.DB, cid, iid);
  if (!item) return c.json({ ok: false, errors: ["Underlaget finns inte"] }, 404);
  if (item.status !== "open") return c.json({ ok: false, errors: [`Underlaget är redan ${item.status === "rejected" ? "avvisat" : `bokfört (${item.voucher_ref})`}`] }, 409);
  const body = await c.req.json<{ voucher: NewVoucher; reviewed?: Reviewed }>();
  const v: NewVoucher = {
    date: String(body.voucher?.date ?? ""),
    text: String(body.voucher?.text ?? ""),
    rows: (body.voucher?.rows ?? []).map((r) => ({ account: String(r.account ?? "").trim(), amount: Number(r.amount), text: r.text })),
  };
  const year = await c.env.DB.prepare("SELECT id, start_date, end_date, locked_at FROM fiscal_years WHERE company_id = ? AND start_date <= ? AND end_date >= ?")
    .bind(cid, v.date, v.date)
    .first<YearRow>();
  if (!year) return c.json({ ok: false, errors: [`Det finns inget räkenskapsår för ${v.date || "datumet"}. Skapa det först (knappen Nytt räkenskapsår).`] }, 422);
  await addTemplateAccounts(c.env.DB, cid, c.get("user").id, v.rows.map((r) => r.account));
  const errors = await checkAgainstDb(c, cid, year, v);
  if (errors.length) return c.json({ ok: false, errors }, 422);

  const { id, stmts } = insertVoucher(c, cid, year.id, v, "suggestion", null);
  const db = c.env.DB;
  await db.batch([
    ...stmts,
    db.prepare("UPDATE attachments SET voucher_id = ? WHERE id = ? AND voucher_id IS NULL").bind(id, item.attachment_id),
    db
      .prepare(
        `UPDATE inbox_items SET status = 'posted', voucher_id = ?, doc_date = ?, supplier = ?, invoice_no = ?, description = ?, total_ore = ?, vat_ore = ?, updated_at = datetime('now')
         WHERE id = ? AND status = 'open'`,
      )
      .bind(id, ...reviewedValues(body.reviewed, item), iid),
    audit(db, { companyId: cid, userId: c.get("user").id, action: "inbox_post", entity: "inbox_item", entityId: iid, details: { voucherId: id, basedOn: item.interpretation ? (JSON.parse(item.interpretation) as Interpretation).suggestion.based_on : null } }),
  ]);
  const created = await db.prepare("SELECT series, number FROM vouchers WHERE id = ?").bind(id).first<{ series: string; number: number }>();
  return c.json({ ok: true, id, series: created!.series, number: created!.number });
});

/** Lägger till BAS-konton som en mall eller regel använder men som saknas i företagets kontoplan. */
export async function addTemplateAccounts(db: D1Database, cid: string, userId: string, accounts: string[]) {
  const wanted = [...new Set(accounts)].filter((a) => TEMPLATE_ACCOUNT_NAMES[a]);
  if (!wanted.length) return;
  const have = await db.prepare(`SELECT number FROM accounts WHERE company_id = ? AND number IN (${wanted.map(() => "?").join(",")})`).bind(cid, ...wanted).all<{ number: string }>();
  const missing = wanted.filter((a) => !have.results.some((h) => h.number === a));
  if (!missing.length) return;
  await db.batch(
    missing.flatMap((a) => [
      db.prepare("INSERT OR IGNORE INTO accounts (company_id, number, name) VALUES (?, ?, ?)").bind(cid, a, TEMPLATE_ACCOUNT_NAMES[a]!),
      audit(db, { companyId: cid, userId, action: "account_create", entity: "account", entityId: a, details: { name: TEMPLATE_ACCOUNT_NAMES[a], via: "mall" } }),
    ]),
  );
}

/** Koppla underlaget till en verifikation som redan finns (till exempel en faktura som bokfördes utan underlag). */
inbox.post("/:cid/inbox/:iid/link", async (c) => {
  const { cid, iid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ ok: false, errors: ["Saknar behörighet"] }, 403);
  const item = await getItem(c.env.DB, cid, iid);
  if (!item || item.status !== "open") return c.json({ ok: false, errors: ["Underlaget finns inte eller är redan hanterat"] }, 404);
  const { voucherId, reviewed } = await c.req.json<{ voucherId: string; reviewed?: Reviewed }>();
  const v = await c.env.DB.prepare("SELECT id, series, number FROM vouchers WHERE id = ? AND company_id = ?").bind(voucherId, cid).first<{ id: string; series: string; number: number }>();
  if (!v) return c.json({ ok: false, errors: ["Verifikationen finns inte"] }, 404);
  const db = c.env.DB;
  await db.batch([
    db.prepare("UPDATE attachments SET voucher_id = ? WHERE id = ? AND voucher_id IS NULL").bind(v.id, item.attachment_id),
    db
      .prepare(
        `UPDATE inbox_items SET status = 'linked', voucher_id = ?, doc_date = ?, supplier = ?, invoice_no = ?, description = ?, total_ore = ?, vat_ore = ?, updated_at = datetime('now')
         WHERE id = ? AND status = 'open'`,
      )
      .bind(v.id, ...reviewedValues(reviewed, item), iid),
    audit(db, { companyId: cid, userId: c.get("user").id, action: "inbox_link", entity: "inbox_item", entityId: iid, details: { voucherId: v.id } }),
  ]);
  return c.json({ ok: true, voucher: `${v.series}${v.number}` });
});

/** Avvisa (dubblett, inte ett underlag). Filen sparas ändå. Kan ångras med reopen. */
inbox.post("/:cid/inbox/:iid/reject", async (c) => {
  const { cid, iid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const { reason, reviewed } = await c.req.json<{ reason?: string; reviewed?: Reviewed }>().catch(() => ({}) as { reason?: string; reviewed?: Reviewed });
  if (!reason?.trim()) return c.json({ error: "Ange varför underlaget avvisas" }, 422);
  const item = await getItem(c.env.DB, cid, iid);
  if (!item || item.status !== "open") return c.json({ error: "Underlaget finns inte eller är redan hanterat" }, 404);
  const r = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE inbox_items SET status = 'rejected', reject_reason = ?, doc_date = ?, supplier = ?, invoice_no = ?, description = ?, total_ore = ?, vat_ore = ?, updated_at = datetime('now')
       WHERE id = ? AND company_id = ? AND status = 'open'`,
    ).bind(reason.trim(), ...reviewedValues(reviewed, item), iid, cid),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "inbox_reject", entity: "inbox_item", entityId: iid, details: { reason } }),
  ]);
  if (!r[0]!.meta.changes) return c.json({ error: "Underlaget finns inte eller är redan hanterat" }, 404);
  return c.json({ ok: true });
});

/**
 * Ta bort ett underlag som aldrig har bokförts (till exempel samma kvitto uppladdat två gånger).
 * Ärendet och filen tas bort. Bokförda underlag kan aldrig tas bort, det stoppas även i databasen.
 */
inbox.delete("/:cid/inbox/:iid", async (c) => {
  const { cid, iid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const db = c.env.DB;
  const item = await db
    .prepare(
      `SELECT i.id, i.status, i.voucher_id, i.supplier, i.total_ore, a.id AS attachment_id, a.voucher_id AS attachment_voucher, a.file_name, a.sha256, a.r2_key
       FROM inbox_items i JOIN attachments a ON a.id = i.attachment_id WHERE i.id = ? AND i.company_id = ?`,
    )
    .bind(iid, cid)
    .first<{ id: string; status: string; voucher_id: string | null; supplier: string | null; total_ore: number | null; attachment_id: string; attachment_voucher: string | null; file_name: string; sha256: string; r2_key: string }>();
  if (!item) return c.json({ error: "Underlaget finns inte" }, 404);
  if (!["open", "rejected"].includes(item.status) || item.voucher_id || item.attachment_voucher)
    return c.json({ error: "Underlaget är bokfört och kan inte tas bort. Fel rättas genom att verifikationen annulleras." }, 409);
  await db.batch([
    db.prepare("DELETE FROM inbox_items WHERE id = ? AND status IN ('open', 'rejected') AND voucher_id IS NULL").bind(iid),
    db.prepare("DELETE FROM attachments WHERE id = ? AND voucher_id IS NULL").bind(item.attachment_id),
    audit(db, { companyId: cid, userId: c.get("user").id, action: "inbox_delete", entity: "inbox_item", entityId: iid, details: { name: item.file_name, sha256: item.sha256, supplier: item.supplier, totalOre: item.total_ore } }),
  ]);
  // Filen kan delas med ett annat underlag (Ångra lägger tillbaka en kopia i kön). Ta bara bort den om ingen annan använder den.
  const shared = await db.prepare("SELECT 1 FROM attachments WHERE r2_key = ?").bind(item.r2_key).first();
  if (!shared) await c.env.FILES.delete(item.r2_key);
  return c.json({ ok: true });
});

inbox.post("/:cid/inbox/:iid/reopen", async (c) => {
  const { cid, iid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const r = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE inbox_items SET status = 'open', reject_reason = NULL, updated_at = datetime('now') WHERE id = ? AND company_id = ? AND status = 'rejected'").bind(iid, cid),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "inbox_reopen", entity: "inbox_item", entityId: iid }),
  ]);
  if (!r[0]!.meta.changes) return c.json({ error: "Finns inte" }, 404);
  return c.json({ ok: true });
});

