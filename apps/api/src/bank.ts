import Anthropic from "@anthropic-ai/sdk";
import {
  applyTemplate, bankFingerprints, checkBasedOn, documentCandidates, formatAmount, formatSek, historyDigest, isPaymentAccount, parseBankStatement, scaleRows,
  SOURCES, suggestBankPosting, suggestionRows, templateById, templateCatalog, uniquePairs, voucherCandidates,
  type BankSuggestion, type BankTransaction, type BookedBankRow, type DraftRow, type Source,
} from "@aa/core";
import { Hono, type Context } from "hono";
import { InterpretError, suggestBankPostingAi, type Interpretation } from "./ai";
import { canWrite, checkAgainstDb, insertVoucher, role, type NewVoucher, type YearRow } from "./bookkeeping";
import type { AppEnv } from "./env";
import { addTemplateAccounts, loadHistory } from "./inbox";
import { audit, multiInsert, newId, sha256Hex } from "./util";

/**
 * Bankimport: läs in kontoutdrag, stäm av posterna mot bokföringen och bokför resten.
 * Varje post kopplas till en befintlig verifikation, bokförs som en ny (med eller utan underlag från kön)
 * eller markeras som hanterad med en förklaring.
 */
export const bank = new Hono<AppEnv>();

const MAX_BYTES = 10 * 1024 * 1024;
const isBankAccount = (a: string) => /^19\d\d$/.test(a);

interface TxRow {
  id: string;
  import_id: string;
  account: string;
  date: string;
  tx_date: string | null;
  text: string;
  reference: string | null;
  amount_ore: number;
  balance_ore: number | null;
  status: "open" | "matched" | "posted" | "ignored";
  voucher_id: string | null;
  note: string | null;
  suggestion: string | null;
  voucher_ref?: string | null;
}

const asTx = (r: TxRow): BankTransaction & { id: string } => ({
  id: r.id, date: r.date, transactionDate: r.tx_date ?? undefined, text: r.text, reference: r.reference ?? undefined, amount: r.amount_ore,
});

const shift = (iso: string, d: number) => new Date(Date.parse(iso) + d * 864e5).toISOString().slice(0, 10);

/** Verifikationer med rad på bankkontot som inte redan är avstämda, inom datumintervallet. Annullerade och annulleringar räknas inte. */
async function bookedRows(db: D1Database, cid: string, account: string, from: string, to: string): Promise<BookedBankRow[]> {
  const r = await db
    .prepare(
      `SELECT v.id, v.series || v.number || ' (' || substr(fy.start_date, 1, 4) || ')' AS ref, v.date, v.text, SUM(r.amount_ore) AS amount
       FROM vouchers v JOIN voucher_rows r ON r.voucher_id = v.id AND r.account = ? JOIN fiscal_years fy ON fy.id = v.fiscal_year_id
       WHERE v.company_id = ? AND v.date BETWEEN ? AND ? AND v.corrects_voucher_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM vouchers x WHERE x.corrects_voucher_id = v.id)
         AND NOT EXISTS (SELECT 1 FROM bank_transactions b WHERE b.voucher_id = v.id)
       GROUP BY v.id`,
    )
    .bind(account, cid, from, to)
    .all<BookedBankRow>();
  return r.results;
}

/** Bokfört saldo på kontot vid dagens slut (IB för året + verifikationer t.o.m. datumet), eller null om året saknas. */
async function bookBalance(db: D1Database, cid: string, account: string, date: string): Promise<number | null> {
  const y = await db.prepare("SELECT id FROM fiscal_years WHERE company_id = ? AND start_date <= ? AND end_date >= ?").bind(cid, date, date).first<{ id: string }>();
  if (!y) return null;
  const r = await db
    .prepare(
      `SELECT COALESCE((SELECT amount_ore FROM opening_balances WHERE fiscal_year_id = ?1 AND account = ?2), 0)
            + COALESCE((SELECT SUM(r.amount_ore) FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id WHERE v.fiscal_year_id = ?1 AND r.account = ?2 AND v.date <= ?3), 0) AS bal`,
    )
    .bind(y.id, account, date)
    .first<{ bal: number }>();
  return r?.bal ?? 0;
}

/** Bankkonton i kontoplanen (19xx) och läget för valt konto. */
bank.get("/:cid/bank", async (c) => {
  const cid = c.req.param("cid");
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const db = c.env.DB;
  // Bankkonton som används (har verifikationsrader eller inlästa kontoutdrag), alltid 1930.
  const accounts = (
    await db
      .prepare(
        `SELECT a.number, a.name FROM accounts a WHERE a.company_id = ?1 AND a.number LIKE '19__' AND a.number NOT LIKE '191_'
           AND (a.number = '1930' OR EXISTS (SELECT 1 FROM bank_imports b WHERE b.company_id = a.company_id AND b.account = a.number)
                OR EXISTS (SELECT 1 FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id WHERE v.company_id = a.company_id AND r.account = a.number))
         ORDER BY a.number`,
      )
      .bind(cid)
      .all<{ number: string; name: string }>()
  ).results;
  const account = c.req.query("account") ?? (accounts.some((a) => a.number === "1930") ? "1930" : accounts[0]?.number ?? "1930");
  const [counts, imports, uninterpreted] = await Promise.all([
    db.prepare("SELECT status, COUNT(*) AS n FROM bank_transactions WHERE company_id = ? AND account = ? GROUP BY status").bind(cid, account).all<{ status: string; n: number }>(),
    db
      .prepare("SELECT id, file_name, format, bank_account, period_from, period_to, opening_ore, closing_ore, tx_count, new_count, created_at FROM bank_imports WHERE company_id = ? AND account = ? ORDER BY created_at DESC LIMIT 20")
      .bind(cid, account)
      .all<{ id: string; period_to: string | null; closing_ore: number | null }>(),
    // Underlag i kön utan belopp (inte tolkade) kan inte matchas mot bankposterna förrän de tolkas.
    db
      .prepare(
        `SELECT i.id, a.file_name, i.interpret_status, i.interpret_error FROM inbox_items i JOIN attachments a ON a.id = i.attachment_id
         WHERE i.company_id = ? AND i.status = 'open' AND i.total_ore IS NULL AND i.interpret_status <> 'running'
           AND (a.content_type = 'application/pdf' OR a.content_type IN ('image/jpeg', 'image/png', 'image/gif', 'image/webp'))
         ORDER BY i.created_at LIMIT 50`,
      )
      .bind(cid)
      .all<{ id: string; file_name: string; interpret_status: string; interpret_error: string | null }>(),
  ]);
  // Avstämning av saldot: bankens saldo vid periodens slut mot bokfört saldo samma dag.
  const latest = imports.results.find((i) => i.period_to && i.closing_ore != null);
  const balance = latest ? { date: latest.period_to!, bank: latest.closing_ore!, books: await bookBalance(db, cid, account, latest.period_to!) } : null;
  return c.json({
    accounts,
    account,
    counts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])),
    imports: imports.results,
    balance,
    ai: !!c.env.ANTHROPIC_API_KEY,
    uninterpreted: uninterpreted.results,
  });
});

/** Läs in ett kontoutdrag. Body = filen, ?name=filnamn&account=1930. Poster som redan finns hoppas över. */
bank.post("/:cid/bank/import", async (c) => {
  const cid = c.req.param("cid");
  if (!canWrite(await role(c, cid))) return c.json({ ok: false, message: "Saknar behörighet" }, 403);
  const name = c.req.query("name") ?? "kontoutdrag";
  const account = c.req.query("account") ?? "1930";
  const db = c.env.DB;
  if (!isBankAccount(account)) return c.json({ ok: false, message: "Välj ett bankkonto (19xx)" }, 422);
  const known = await db.prepare("SELECT 1 FROM accounts WHERE company_id = ? AND number = ?").bind(cid, account).first();
  if (!known) return c.json({ ok: false, message: `Konto ${account} finns inte i kontoplanen` }, 422);
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.length > MAX_BYTES) return c.json({ ok: false, message: "Filen är större än 10 MB" }, 413);

  let st;
  try {
    st = await parseBankStatement(bytes);
  } catch (e) {
    return c.json({ ok: false, message: e instanceof Error ? e.message : "Filen kunde inte läsas" }, 422);
  }
  const warnings = [...st.warnings];
  if (st.currency && st.currency !== "SEK") warnings.push(`Kontot är i ${st.currency}. Beloppen läses in som de står, utan omräkning till kronor.`);

  const sha = await sha256Hex(bytes);
  const importId = newId();
  const key = `companies/${cid}/bank/${importId}/${name.replace(/[^\w.\-åäöÅÄÖ ()]/g, "_")}`;
  await c.env.FILES.put(key, bytes, { customMetadata: { sha256: sha } });
  const fps = bankFingerprints(st.transactions);
  const t = st.transactions;
  const user = c.get("user");
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO bank_imports (id, company_id, account, file_name, sha256, r2_key, format, bank_account, period_from, period_to, opening_ore, closing_ore, tx_count, new_count, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .bind(importId, cid, account, name, sha, key, st.format, st.account ?? null, t[0]!.date, t[t.length - 1]!.date, st.opening?.amount ?? null, st.closing?.amount ?? null, t.length, user.id),
      ...multiInsert(
        db,
        "INSERT OR IGNORE INTO bank_transactions (id, company_id, import_id, account, fingerprint, date, tx_date, text, reference, amount_ore, balance_ore)",
        11,
        t.map((x, i) => [newId(), cid, importId, account, fps[i], x.date, x.transactionDate ?? null, x.text.slice(0, 500), x.reference ?? null, x.amount, x.balance ?? null]),
      ),
      db.prepare("UPDATE bank_imports SET new_count = (SELECT COUNT(*) FROM bank_transactions WHERE import_id = ?1) WHERE id = ?1").bind(importId),
      audit(db, { companyId: cid, userId: user.id, action: "bank_import", entity: "bank_import", entityId: importId, details: { name, account, sha256: sha, transactions: t.length } }),
    ]);
  } catch (e) {
    await c.env.FILES.delete(key);
    throw e;
  }
  const added = (await db.prepare("SELECT new_count FROM bank_imports WHERE id = ?").bind(importId).first<{ new_count: number }>())!.new_count;
  const matched = await autoMatch(c, cid, account);
  return c.json({
    ok: true,
    format: st.format,
    columns: st.columns ?? null,
    bankAccount: st.account ?? null,
    from: t[0]!.date,
    to: t[t.length - 1]!.date,
    total: t.length,
    added,
    duplicates: t.length - added,
    matched,
    warnings,
  });
});

/** Kopplar poster som entydigt motsvarar en bokförd verifikation (samma belopp, högst 5 dagar isär, inga andra kandidater). */
async function autoMatch(c: Context<AppEnv>, cid: string, account: string): Promise<number> {
  const db = c.env.DB;
  const open = (await db.prepare("SELECT * FROM bank_transactions WHERE company_id = ? AND account = ? AND status = 'open' ORDER BY date").bind(cid, account).all<TxRow>()).results;
  if (!open.length) return 0;
  const rows = await bookedRows(db, cid, account, shift(open[0]!.date, -10), shift(open[open.length - 1]!.date, 10));
  const pairs = uniquePairs(open.map(asTx), rows);
  if (!pairs.size) return 0;
  const stmts = [...pairs].map(([tid, v]) =>
    db.prepare("UPDATE bank_transactions SET status = 'matched', voucher_id = ?, updated_at = datetime('now') WHERE id = ? AND status = 'open'").bind(v.id, tid),
  );
  stmts.push(audit(db, { companyId: cid, userId: c.get("user").id, action: "bank_auto_match", entity: "bank_account", entityId: account, details: { count: pairs.size } }));
  await db.batch(stmts);
  return pairs.size;
}

bank.post("/:cid/bank/auto-match", async (c) => {
  const cid = c.req.param("cid");
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  return c.json({ ok: true, matched: await autoMatch(c, cid, c.req.query("account") ?? "1930") });
});

interface DocRow { id: string; attachment_id: string; doc_date: string | null; supplier: string | null; description: string | null; total_ore: number; vat_ore: number | null; interpretation: string | null; file_name: string; content_type: string }

/** Konteringen för ett underlag ur kön när det betalats från bankkontot. */
function documentRows(d: DocRow, bankAccount: string, total: number): { text: string; rows: DraftRow[]; sources: Source[] } {
  const interp = d.interpretation ? (JSON.parse(d.interpretation) as Interpretation) : null;
  const text = interp?.suggestion.text || [d.supplier, d.description].filter(Boolean).join(", ") || d.file_name;
  if (!interp) return { text, rows: [], sources: [] };
  const p = interp.proposal;
  const t = p?.level === "template" ? templateById(p.template_id) : undefined;
  if (t) {
    const r = applyTemplate(t, { date: d.doc_date ?? new Date().toISOString().slice(0, 10), total, vat: d.vat_ore, paymentAccount: bankAccount, persons: p?.persons });
    return { text, rows: r.rows, sources: r.sources };
  }
  // Betalningsraden (kredit på ett betalkonto) byts mot bankkontot.
  const rows = suggestionRows(interp.suggestion.rows).map((r) => (r.amount < 0 && isPaymentAccount(r.account) ? { ...r, account: bankAccount } : r));
  return { text, rows: scaleRows(rows, total, d.vat_ore), sources: p?.sources ?? [SOURCES.bas] };
}

/** Poster med status (standard open), med förslag: verifikationer att koppla, underlag i kön och konteringsförslag. */
bank.get("/:cid/bank/transactions", async (c) => {
  const cid = c.req.param("cid");
  if (!(await role(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const account = c.req.query("account") ?? "1930";
  const status = c.req.query("status") ?? "open";
  const db = c.env.DB;
  const txs = (
    await db
      .prepare(
        `SELECT b.*, (SELECT v.series || v.number || ' (' || substr(v.date, 1, 4) || ')' FROM vouchers v WHERE v.id = b.voucher_id) AS voucher_ref
         FROM bank_transactions b WHERE b.company_id = ? AND b.account = ? AND b.status = ? ORDER BY b.date ${status === "open" ? "ASC" : "DESC"}, b.rowid LIMIT 500`,
      )
      .bind(cid, account, status)
      .all<TxRow>()
  ).results;
  if (status !== "open" || !txs.length) return c.json(txs.map(({ suggestion, ...t }) => ({ ...t, suggestion: suggestion ? JSON.parse(suggestion) : null })));

  const dates = txs.map((t) => t.date).sort();
  const [rows, docs, history] = await Promise.all([
    bookedRows(db, cid, account, shift(dates[0]!, -45), shift(dates[dates.length - 1]!, 15)),
    db
      .prepare(
        `SELECT i.id, i.attachment_id, i.doc_date, i.supplier, i.description, i.total_ore, i.vat_ore, i.interpretation, a.file_name, a.content_type
         FROM inbox_items i JOIN attachments a ON a.id = i.attachment_id WHERE i.company_id = ? AND i.status = 'open' AND i.total_ore IS NOT NULL`,
      )
      .bind(cid)
      .all<DocRow>(),
    loadHistory(db, cid),
  ]);
  const docList = docs.results.map((d) => ({ ...d, date: d.doc_date, total: d.total_ore }));
  return c.json(
    txs.map(({ suggestion, ...t }) => {
      const tx = asTx({ ...t, suggestion });
      const stored = suggestion ? (JSON.parse(suggestion) as BankSuggestion & { level: string }) : null;
      return {
        ...t,
        candidates: voucherCandidates(tx, rows).slice(0, 5),
        documents: documentCandidates(tx, docList)
          .slice(0, 3)
          .map((d) => ({ id: d.id, attachment_id: d.attachment_id, interpreted: !!d.interpretation, date: d.doc_date, supplier: d.supplier, description: d.description, total_ore: d.total_ore, file_name: d.file_name, content_type: d.content_type, ...documentRows(d, account, -t.amount_ore) })),
        suggestion: stored ?? suggestBankPosting(tx, account, history),
      };
    }),
  );
});

const getTx = (db: D1Database, cid: string, tid: string) => db.prepare("SELECT * FROM bank_transactions WHERE id = ? AND company_id = ?").bind(tid, cid).first<TxRow>();

/** Koppla posten till en verifikation som redan är bokförd. */
bank.post("/:cid/bank/transactions/:tid/match", async (c) => {
  const { cid, tid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ ok: false, errors: ["Saknar behörighet"] }, 403);
  const db = c.env.DB;
  const tx = await getTx(db, cid, tid);
  if (!tx || tx.status !== "open") return c.json({ ok: false, errors: ["Posten finns inte eller är redan hanterad"] }, 404);
  const { voucherId } = await c.req.json<{ voucherId: string }>();
  const v = await db
    .prepare(
      `SELECT v.id, v.series, v.number, (SELECT SUM(amount_ore) FROM voucher_rows r WHERE r.voucher_id = v.id AND r.account = ?) AS amount,
              (SELECT 1 FROM bank_transactions b WHERE b.voucher_id = v.id) AS taken
       FROM vouchers v WHERE v.id = ? AND v.company_id = ?`,
    )
    .bind(tx.account, voucherId, cid)
    .first<{ id: string; series: string; number: number; amount: number | null; taken: number | null }>();
  if (!v) return c.json({ ok: false, errors: ["Verifikationen finns inte"] }, 404);
  if (v.taken) return c.json({ ok: false, errors: [`${v.series}${v.number} är redan avstämd mot en annan bankpost`] }, 409);
  if (v.amount !== tx.amount_ore)
    return c.json({ ok: false, errors: [`${v.series}${v.number} har ${formatSek(v.amount ?? 0)} kr på ${tx.account}, bankposten ${formatSek(tx.amount_ore)} kr`] }, 422);
  await db.batch([
    db.prepare("UPDATE bank_transactions SET status = 'matched', voucher_id = ?, updated_at = datetime('now') WHERE id = ? AND status = 'open'").bind(v.id, tid),
    audit(db, { companyId: cid, userId: c.get("user").id, action: "bank_match", entity: "bank_transaction", entityId: tid, details: { voucherId: v.id } }),
  ]);
  return c.json({ ok: true, voucher: `${v.series}${v.number}` });
});

/**
 * Bokför posten som en ny verifikation. Med inboxItemId bokförs samtidigt underlaget från kön:
 * filen kopplas till verifikationen och ärendet i kön stängs. Allt i en transaktion.
 */
bank.post("/:cid/bank/transactions/:tid/post", async (c) => {
  const { cid, tid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ ok: false, errors: ["Saknar behörighet"] }, 403);
  const db = c.env.DB;
  const tx = await getTx(db, cid, tid);
  if (!tx || tx.status !== "open") return c.json({ ok: false, errors: ["Posten finns inte eller är redan hanterad"] }, 404);
  const body = await c.req.json<{ voucher: NewVoucher; inboxItemId?: string | null }>();
  const v: NewVoucher = {
    date: String(body.voucher?.date ?? ""),
    text: String(body.voucher?.text ?? ""),
    rows: (body.voucher?.rows ?? []).map((r) => ({ account: String(r.account ?? "").trim(), amount: Number(r.amount), text: r.text })),
  };
  const onBank = v.rows.filter((r) => r.account === tx.account).reduce((s, r) => s + r.amount, 0);
  if (onBank !== tx.amount_ore)
    return c.json({ ok: false, errors: [`Konto ${tx.account} ska ha bankpostens belopp, ${formatSek(Math.abs(tx.amount_ore))} kr (${tx.amount_ore > 0 ? "debet" : "kredit"})`] }, 422);
  const year = await db.prepare("SELECT id, start_date, end_date, locked_at FROM fiscal_years WHERE company_id = ? AND start_date <= ? AND end_date >= ?").bind(cid, v.date, v.date).first<YearRow>();
  if (!year) return c.json({ ok: false, errors: [`Det finns inget räkenskapsår för ${v.date || "datumet"}. Skapa det först (knappen Nytt räkenskapsår).`] }, 422);
  let item: { id: string; attachment_id: string } | null = null;
  if (body.inboxItemId) {
    item = await db.prepare("SELECT id, attachment_id FROM inbox_items WHERE id = ? AND company_id = ? AND status = 'open'").bind(body.inboxItemId, cid).first<{ id: string; attachment_id: string }>();
    if (!item) return c.json({ ok: false, errors: ["Underlaget finns inte längre i kön"] }, 409);
  }
  await addTemplateAccounts(db, cid, c.get("user").id, v.rows.map((r) => r.account));
  const errors = await checkAgainstDb(c, cid, year, v);
  if (errors.length) return c.json({ ok: false, errors }, 422);

  const { id, stmts } = insertVoucher(c, cid, year.id, v, "suggestion", null);
  stmts.push(db.prepare("UPDATE bank_transactions SET status = 'posted', voucher_id = ?, updated_at = datetime('now') WHERE id = ?").bind(id, tid));
  if (item)
    stmts.push(
      db.prepare("UPDATE attachments SET voucher_id = ? WHERE id = ? AND voucher_id IS NULL").bind(id, item.attachment_id),
      db.prepare("UPDATE inbox_items SET status = 'posted', voucher_id = ?, updated_at = datetime('now') WHERE id = ? AND status = 'open'").bind(id, item.id),
    );
  stmts.push(audit(db, { companyId: cid, userId: c.get("user").id, action: "bank_post", entity: "bank_transaction", entityId: tid, details: { voucherId: id, inboxItemId: item?.id ?? null } }));
  await db.batch(stmts);
  const created = (await db.prepare("SELECT series, number FROM vouchers WHERE id = ?").bind(id).first<{ series: string; number: number }>())!;
  return c.json({ ok: true, id, series: created.series, number: created.number });
});

/** Markera posten som hanterad utan bokföring (till exempel redan bokförd på annat sätt). Kräver en förklaring. */
bank.post("/:cid/bank/transactions/:tid/ignore", async (c) => {
  const { cid, tid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const { note } = await c.req.json<{ note?: string }>().catch(() => ({}) as { note?: string });
  if (!note?.trim()) return c.json({ error: "Skriv varför posten inte ska bokföras" }, 422);
  const r = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE bank_transactions SET status = 'ignored', note = ?, updated_at = datetime('now') WHERE id = ? AND company_id = ? AND status = 'open'").bind(note.trim().slice(0, 500), tid, cid),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "bank_ignore", entity: "bank_transaction", entityId: tid, details: { note } }),
  ]);
  if (!r[0]!.meta.changes) return c.json({ error: "Posten finns inte eller är redan hanterad" }, 404);
  return c.json({ ok: true });
});

/** Ångra en koppling eller en markering. En bokförd post ångras genom att verifikationen annulleras. */
bank.post("/:cid/bank/transactions/:tid/reopen", async (c) => {
  const { cid, tid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  const r = await c.env.DB.batch([
    c.env.DB.prepare("UPDATE bank_transactions SET status = 'open', voucher_id = NULL, note = NULL, updated_at = datetime('now') WHERE id = ? AND company_id = ? AND status IN ('matched', 'ignored')").bind(tid, cid),
    audit(c.env.DB, { companyId: cid, userId: c.get("user").id, action: "bank_reopen", entity: "bank_transaction", entityId: tid }),
  ]);
  if (!r[0]!.meta.changes) return c.json({ error: "Posten kan inte öppnas igen. En bokförd post ångras genom att verifikationen annulleras." }, 409);
  return c.json({ ok: true });
});

/** Fråga Claude om ett konteringsförslag för en post som varken historiken eller reglerna kan föreslå något för. */
bank.post("/:cid/bank/transactions/:tid/suggest", async (c) => {
  const { cid, tid } = c.req.param();
  if (!canWrite(await role(c, cid))) return c.json({ error: "Saknar behörighet" }, 403);
  if (!c.env.ANTHROPIC_API_KEY) return c.json({ error: "Ingen API-nyckel för Claude är inlagd (ANTHROPIC_API_KEY)" }, 503);
  const db = c.env.DB;
  const tx = await getTx(db, cid, tid);
  if (!tx || tx.status !== "open") return c.json({ error: "Posten finns inte eller är redan hanterad" }, 404);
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
  try {
    const r = await suggestBankPostingAi(
      c.env.ANTHROPIC_API_KEY,
      { date: tx.date, text: tx.text, amount: formatAmount(tx.amount_ore).replace(".", ","), reference: tx.reference, bankAccount: tx.account },
      { companyName: company?.name ?? "", companyForm: company?.form ?? "EF", accounts: accounts.results.map((a) => `${a.number} ${a.name}`).join("\n"), history: historyDigest(history), templates: templateCatalog() },
      c.env.ANTHROPIC_BASE_URL,
    );
    const basedOn = checkBasedOn(r.based_on, suggestionRows(r.rows), history);
    if (!basedOn.valid) r.based_on = null;
    const warnings = [...basedOn.warnings, ...r.warnings];
    let rows = suggestionRows(r.rows);
    let sources: Source[] = [SOURCES.bas];
    let level = "ai";
    const t = !r.based_on ? templateById(r.template_id) : undefined;
    if (t && tx.amount_ore < 0) {
      // Mallen räknas av regelmotorn. Momsen syns inte på kontoutdraget, så ingen moms dras av utan underlag.
      const res = applyTemplate(t, { date: tx.date, total: -tx.amount_ore, vat: 0, paymentAccount: tx.account });
      rows = res.rows;
      sources = res.sources;
      level = "template";
      if (t.vat === "domestic") warnings.push("Ingen moms är avdragen eftersom kontoutdraget inte visar momsen. Ladda upp kvittot i kön om det finns moms att dra av.");
      warnings.push(...res.warnings);
    }
    const onBank = rows.filter((x) => x.account === tx.account).reduce((s, x) => s + x.amount, 0);
    if (onBank !== tx.amount_ore) warnings.push(`Förslaget har inte bankpostens belopp på ${tx.account}. Rätta raderna.`);
    const suggestion = { level, text: r.text, based_on: r.based_on, rows, note: r.explanation, warnings, sources, template_id: t?.id ?? r.template_id };
    await db.batch([
      db.prepare("UPDATE bank_transactions SET suggestion = ?, updated_at = datetime('now') WHERE id = ?").bind(JSON.stringify(suggestion), tid),
      audit(db, { companyId: cid, userId: c.get("user").id, action: "bank_suggest", entity: "bank_transaction", entityId: tid, details: { basedOn: r.based_on, template: r.template_id } }),
    ]);
    return c.json({ ok: true, suggestion });
  } catch (e) {
    console.error("bank suggest", e);
    const msg =
      e instanceof InterpretError ? e.message
      : e instanceof Anthropic.AuthenticationError ? "API-nyckeln för Claude godtogs inte. Kontrollera ANTHROPIC_API_KEY."
      : e instanceof Anthropic.RateLimitError ? "För många anrop till Claude just nu. Försök igen om en stund."
      : e instanceof Anthropic.APIError ? `Claude svarade med fel (${e.status ?? "nätverk"}). Försök igen.`
      : "Förslaget misslyckades. Försök igen.";
    return c.json({ error: msg }, 502);
  }
});


