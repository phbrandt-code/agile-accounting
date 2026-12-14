import { closingBalances, diffBalances, formatAmount, parseSie, validateSie, type SieIssue } from "@aa/core";
import type { Env, User } from "./env";
import { audit, multiInsert, newId, orgKey, sha256Hex } from "./util";

export interface ImportResult {
  ok: boolean;
  importId?: string;
  companyId?: string;
  fiscalYearId?: string;
  summary: ReturnType<typeof validateSie>["summary"];
  issues: SieIssue[];
}

/**
 * Importerar en SIE-fil (typ 4) till ett företag.
 * - Filen valideras först. Vid fel sparas ingenting.
 * - Ett räkenskapsår kan bara importeras en gång (bokförda verifikationer är oföränderliga).
 * - Originalfilen sparas i R2 och importen loggas i behandlingshistoriken.
 * - Allt skrivs i en enda D1-batch, som är en transaktion.
 */
export async function importSie(env: Env, user: User, bytes: Uint8Array, fileName: string, companyId?: string): Promise<ImportResult> {
  const file = parseSie(bytes);
  const validation = validateSie(file);
  const issues = [...validation.issues];
  const fail = (code: string, message: string): ImportResult => ({
    ok: false,
    summary: validation.summary,
    issues: [...issues, { level: "error", code, message }],
  });

  if (!validation.ok) return { ok: false, summary: validation.summary, issues };
  const year = file.years.find((y) => y.index === 0)!;
  const db = env.DB;

  // Företag: befintligt (med behörighet) eller nytt från filens #ORGNR/#FNAMN.
  let cid = companyId;
  if (cid) {
    const company = await db
      .prepare("SELECT c.id, c.org_nr FROM companies c JOIN memberships m ON m.company_id = c.id WHERE c.id = ? AND m.user_id = ? AND m.role IN ('owner','accountant')")
      .bind(cid, user.id)
      .first<{ id: string; org_nr: string }>();
    if (!company) return fail("no_access", "Företaget finns inte eller du saknar behörighet");
    if (file.orgNr && orgKey(file.orgNr) !== orgKey(company.org_nr)) {
      return fail("org_mismatch", `Filen gäller ${file.orgNr}, men företaget har organisationsnummer ${company.org_nr}`);
    }
  } else {
    if (!file.orgNr) return fail("no_orgnr", "Filen saknar #ORGNR, välj vilket företag den gäller");
    const existing = await db
      .prepare("SELECT c.id, c.org_nr FROM companies c JOIN memberships m ON m.company_id = c.id WHERE m.user_id = ?")
      .bind(user.id)
      .all<{ id: string; org_nr: string }>();
    cid = existing.results.find((c) => orgKey(c.org_nr) === orgKey(file.orgNr!))?.id;
  }

  const newCompany = !cid;
  cid ??= newId();

  if (!newCompany) {
    const already = await db
      .prepare("SELECT fy.id, (SELECT COUNT(*) FROM vouchers v WHERE v.fiscal_year_id = fy.id) AS n FROM fiscal_years fy WHERE fy.company_id = ? AND fy.start_date = ?")
      .bind(cid, year.start)
      .first<{ id: string; n: number }>();
    if (already) {
      return fail("year_exists", `Räkenskapsåret ${year.start} – ${year.end} är redan importerat (${already.n} verifikationer). Bokförda verifikationer kan inte ersättas.`);
    }
  }

  // Verifikationsnummer måste vara heltal för att kunna kontrollera nummerföljden.
  for (const v of file.vouchers) {
    if (!/^\d+$/.test(v.number)) return fail("voucher_number", `Verifikationsnummer "${v.number}" i serie ${v.series} är inte ett heltal`);
  }

  // Kontinuitet: föregående års UB (om det finns i databasen) ska vara årets IB.
  if (!newCompany) {
    const prev = await db
      .prepare("SELECT id FROM fiscal_years WHERE company_id = ? AND end_date < ? ORDER BY end_date DESC LIMIT 1")
      .bind(cid, year.start)
      .first<{ id: string }>();
    if (prev) {
      const prevUb = await balancesForYear(db, prev.id);
      const ib = new Map(file.openingBalances.filter((b) => b.yearIndex === 0).map((b) => [b.account, b.amount]));
      const eq = (m: Map<string, number>) => [...m].filter(([a]) => a.startsWith("20")).reduce((s, [, v]) => s + v, 0);
      const strip = (m: Map<string, number>) => new Map([...m].filter(([a]) => !a.startsWith("20")));
      for (const d of diffBalances(strip(prevUb), strip(ib))) {
        issues.push({ level: "warning", code: "ib_continuity", message: `Konto ${d.account}: IB ${formatAmount(d.actual)} skiljer sig från föregående års UB ${formatAmount(d.expected)}` });
      }
      if (eq(prevUb) !== eq(ib)) {
        issues.push({ level: "warning", code: "ib_equity", message: "Eget kapital vid årets början stämmer inte med föregående års UB" });
      }
    }
  }

  const importId = newId();
  const fyId = newId();
  const sha = await sha256Hex(bytes);
  const r2Key = `companies/${cid}/imports/${importId}/${fileName.replace(/[^\w.\-åäöÅÄÖ ]/g, "_")}`;
  await env.FILES.put(r2Key, bytes, { customMetadata: { sha256: sha, importedBy: user.id }, httpMetadata: { contentType: "text/plain" } });

  const stmts: D1PreparedStatement[] = [];
  if (newCompany) {
    stmts.push(db.prepare("INSERT INTO companies (id, org_nr, name, form) VALUES (?, ?, ?, 'EF')").bind(cid, file.orgNr!, file.companyName ?? file.orgNr!));
    stmts.push(db.prepare("INSERT INTO memberships (user_id, company_id, role) VALUES (?, ?, 'owner')").bind(user.id, cid));
  }
  if (!newCompany && file.companyName && /[A-Za-zÅÄÖåäö]/.test(file.companyName)) {
    // Äldre exportfiler kan ha personnummer som namn. Ersätt det med ett riktigt namn när ett sådant dyker upp.
    stmts.push(db.prepare("UPDATE companies SET name = ? WHERE id = ? AND name NOT GLOB '*[A-Za-z]*'").bind(file.companyName, cid));
  }
  stmts.push(db.prepare("INSERT INTO fiscal_years (id, company_id, start_date, end_date) VALUES (?, ?, ?, ?)").bind(fyId, cid, year.start, year.end));
  stmts.push(
    ...multiInsert(
      db,
      "INSERT INTO accounts (company_id, number, name, sru)",
      4,
      [...file.accounts.values()].map((a) => [cid, a.number, a.name, a.sru ?? null]),
      "ON CONFLICT (company_id, number) DO UPDATE SET name = excluded.name, sru = COALESCE(excluded.sru, accounts.sru)",
    ),
  );
  stmts.push(
    ...multiInsert(
      db,
      "INSERT INTO opening_balances (fiscal_year_id, account, amount_ore)",
      3,
      file.openingBalances.filter((b) => b.yearIndex === 0).map((b) => [fyId, b.account, b.amount]),
    ),
  );
  stmts.push(
    db
      .prepare("INSERT INTO imports (id, company_id, fiscal_year_id, user_id, file_name, sha256, r2_key, sie_type, program, report_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(importId, cid, fyId, user.id, fileName, sha, r2Key, file.sieType ?? null, validation.summary.program ?? null, JSON.stringify({ summary: validation.summary, issues })),
  );

  const voucherRows: unknown[][] = [];
  const lineRows: unknown[][] = [];
  for (const v of file.vouchers) {
    const vid = newId();
    voucherRows.push([vid, cid, fyId, v.series, Number(v.number), v.date, v.text, v.registeredAt ?? v.date, "sie", importId, user.id]);
    v.rows.forEach((r, i) => {
      lineRows.push([vid, i + 1, r.account, r.amount, r.text ?? null, r.quantity ?? null, r.objects.length ? JSON.stringify(r.objects) : null]);
    });
  }
  stmts.push(
    ...multiInsert(db, "INSERT INTO vouchers (id, company_id, fiscal_year_id, series, number, date, text, registered_at, source, import_id, created_by)", 11, voucherRows),
  );
  stmts.push(...multiInsert(db, "INSERT INTO voucher_rows (voucher_id, row_no, account, amount_ore, text, quantity, objects)", 7, lineRows));
  stmts.push(
    audit(db, {
      companyId: cid,
      userId: user.id,
      action: "sie_import",
      entity: "fiscal_year",
      entityId: fyId,
      details: { fileName, sha256: sha, vouchers: file.vouchers.length, rows: lineRows.length },
    }),
  );

  try {
    await db.batch(stmts);
  } catch (e) {
    await env.FILES.delete(r2Key);
    return fail("db", `Importen avbröts, inget sparades: ${(e as Error).message}`);
  }
  return { ok: true, importId, companyId: cid, fiscalYearId: fyId, summary: validation.summary, issues };
}

/** UB för balanskonton i ett år, beräknat från IB och verifikationer i databasen. */
export async function balancesForYear(db: D1Database, fyId: string): Promise<Map<string, number>> {
  const ib = await db.prepare("SELECT account, amount_ore FROM opening_balances WHERE fiscal_year_id = ?").bind(fyId).all<{ account: string; amount_ore: number }>();
  const mv = await db
    .prepare("SELECT r.account, SUM(r.amount_ore) AS amount_ore FROM voucher_rows r JOIN vouchers v ON v.id = r.voucher_id WHERE v.fiscal_year_id = ? GROUP BY r.account")
    .bind(fyId)
    .all<{ account: string; amount_ore: number }>();
  return closingBalances(new Map(ib.results.map((r) => [r.account, r.amount_ore])), new Map(mv.results.map((r) => [r.account, r.amount_ore])));
}
