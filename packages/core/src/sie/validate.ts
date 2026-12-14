import { formatAmount, type Ore } from "../money";
import { closingBalances, diffBalances, resultBalances, sumByAccount } from "../ledger";
import type { SieFile, SieIssue } from "./types";

export interface SieSummary {
  sieType?: number;
  program?: string;
  orgNr?: string;
  companyName?: string;
  year?: { start: string; end: string };
  accountCount: number;
  usedAccountCount: number;
  voucherCount: number;
  rowCount: number;
  series: string[];
  firstDate?: string;
  lastDate?: string;
}

export interface SieValidation {
  ok: boolean;
  issues: SieIssue[];
  summary: SieSummary;
}

const toMap = (list: { yearIndex: number; account: string; amount: Ore }[], year: number) =>
  new Map(list.filter((b) => b.yearIndex === year).map((b) => [b.account, b.amount] as const));

/**
 * Kontrollerar att en SIE-fil går att lita på innan den importeras:
 * balanserade verifikationer, unika nummer, datum inom året,
 * och att IB + verifikationer ger filens UB och RES.
 */
export function validateSie(file: SieFile): SieValidation {
  const issues: SieIssue[] = [...file.warnings];
  const year0 = file.years.find((y) => y.index === 0);

  if (!file.sieType) issues.push({ level: "warning", code: "no_type", message: "#SIETYP saknas" });
  if (!year0) issues.push({ level: "error", code: "no_year", message: "#RAR 0 (aktuellt räkenskapsår) saknas" });
  if (file.sieType === 4 && file.vouchers.length === 0) {
    issues.push({ level: "warning", code: "no_vouchers", message: "SIE typ 4 utan verifikationer" });
  }

  const seen = new Set<string>();
  const used = new Set<string>();
  const series = new Set<string>();
  let rowCount = 0;
  let firstDate: string | undefined;
  let lastDate: string | undefined;

  for (const v of file.vouchers) {
    const id = `${v.series}${v.number}`;
    series.add(v.series);
    if (seen.has(id)) issues.push({ level: "error", code: "duplicate_voucher", message: `Verifikation ${id} finns flera gånger`, line: v.line });
    seen.add(id);
    const sum = v.rows.reduce((s, r) => s + r.amount, 0);
    if (sum !== 0) {
      issues.push({ level: "error", code: "unbalanced", message: `Verifikation ${id} balanserar inte (diff ${formatAmount(sum)})`, line: v.line });
    }
    if (v.rows.length === 0) issues.push({ level: "warning", code: "empty_voucher", message: `Verifikation ${id} saknar rader`, line: v.line });
    if (year0 && (v.date < year0.start || v.date > year0.end)) {
      issues.push({ level: "warning", code: "date_outside_year", message: `Verifikation ${id} har datum ${v.date} utanför räkenskapsåret`, line: v.line });
    }
    for (const r of v.rows) {
      used.add(r.account);
      rowCount++;
      if (!file.accounts.has(r.account)) {
        issues.push({ level: "warning", code: "unknown_account", message: `Konto ${r.account} i ${id} saknas i kontoplanen`, line: v.line });
      }
    }
    if (!firstDate || v.date < firstDate) firstDate = v.date;
    if (!lastDate || v.date > lastDate) lastDate = v.date;
  }

  // Avstämning mot filens egna saldon (bara om filen har dem, dvs typ 2–4).
  const movements = sumByAccount(file.vouchers.flatMap((v) => v.rows));
  const hasUb = file.closingBalances.some((b) => b.yearIndex === 0);
  const hasRes = file.results.some((b) => b.yearIndex === 0);
  if (file.vouchers.length > 0 && hasUb) {
    const computed = closingBalances(toMap(file.openingBalances, 0), movements);
    for (const d of diffBalances(toMap(file.closingBalances, 0), computed)) {
      issues.push({
        level: "error",
        code: "ub_mismatch",
        message: `Konto ${d.account}: UB i filen ${formatAmount(d.expected)}, beräknat ${formatAmount(d.actual)}`,
      });
    }
  }
  if (file.vouchers.length > 0 && hasRes) {
    const computed = resultBalances(movements);
    for (const d of diffBalances(toMap(file.results, 0), computed)) {
      issues.push({
        level: "error",
        code: "res_mismatch",
        message: `Konto ${d.account}: RES i filen ${formatAmount(d.expected)}, beräknat ${formatAmount(d.actual)}`,
      });
    }
  }

  return {
    ok: !issues.some((i) => i.level === "error"),
    issues,
    summary: {
      sieType: file.sieType,
      program: file.program ? `${file.program.name} ${file.program.version}`.trim() : undefined,
      orgNr: file.orgNr,
      companyName: file.companyName,
      year: year0 ? { start: year0.start, end: year0.end } : undefined,
      accountCount: file.accounts.size,
      usedAccountCount: used.size,
      voucherCount: file.vouchers.length,
      rowCount,
      series: [...series].sort(),
      firstDate,
      lastDate,
    },
  };
}
