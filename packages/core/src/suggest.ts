import { formatSek, type Ore } from "./money";
import type { DraftRow } from "./voucher";

/**
 * Hjälp för konteringsförslag: tidigare verifikationer som mönster,
 * och omräkning av ett förslag när användaren rättar beloppen på underlaget.
 */

/** Konton där betalningen syns: bank, kassa, eget kapital (betalt privat), leverantörsskulder, kundfordringar. */
export const isPaymentAccount = (account: string) => /^19\d\d$/.test(account) || ["2013", "2018", "2440", "1510", "2893"].includes(account);

/** Ingående moms som läses direkt från underlaget (inte beräknad moms vid omvänd skattskyldighet). */
const isInputVat = (account: string) => /^264[0-4]$/.test(account);
const isReverseChargeVat = (account: string) => /^26[1-3][4-7]$/.test(account) || account === "2645" || account === "2647";

const round = (x: number) => (x < 0 ? -Math.round(-x) : Math.round(x));

/** Kronor (från tolkningen) till öre. */
export const kronorToOre = (kr: number) => round(kr * 100);

/**
 * Räknar om rader till ett nytt totalbelopp (det som betalas) och, om det går, en ny momssumma.
 * Betalningsraden får exakt totalbeloppet. Öresavrundning läggs på den största kostnads- eller intäktsraden,
 * så att verifikationen alltid balanserar.
 */
export function scaleRows(rows: DraftRow[], total: Ore, vat?: Ore | null): DraftRow[] {
  if (rows.length === 0 || !(total > 0)) return rows.map((r) => ({ ...r }));
  const payIdx = rows.findIndex((r) => isPaymentAccount(r.account));
  const ref = payIdx >= 0 ? Math.abs(rows[payIdx]!.amount) : rows.reduce((s, r) => s + Math.max(0, r.amount), 0);
  if (ref === 0) return rows.map((r) => ({ ...r }));

  const out = rows.map((r) => ({ ...r, amount: round((r.amount * total) / ref) }));
  if (payIdx >= 0) out[payIdx]!.amount = Math.sign(rows[payIdx]!.amount) * total;

  const fixed = new Set<number>(payIdx >= 0 ? [payIdx] : []);
  const vatIdx = rows.map((r, i) => (isInputVat(r.account) ? i : -1)).filter((i) => i >= 0);
  const reverse = rows.some((r) => isReverseChargeVat(r.account));
  if (vat != null && vatIdx.length === 1 && !reverse) {
    const i = vatIdx[0]!;
    out[i]!.amount = (Math.sign(rows[i]!.amount) || 1) * Math.abs(vat);
    fixed.add(i);
  }

  const diff = out.reduce((s, r) => s + r.amount, 0);
  if (diff !== 0) {
    let j = -1;
    out.forEach((r, i) => {
      if (!fixed.has(i) && !isReverseChargeVat(r.account) && (j < 0 || Math.abs(r.amount) > Math.abs(out[j]!.amount))) j = i;
    });
    if (j < 0) j = out.findIndex((_, i) => !fixed.has(i));
    if (j >= 0) out[j]!.amount -= diff;
  }
  return out.filter((r) => r.amount !== 0);
}

/** Rader från tolkningen (debet/kredit i kronor) till verifikationsrader i öre. Små öresfel (högst 2 öre) rättas. */
export function suggestionRows(rows: { account: string; debit: number; credit: number }[]): DraftRow[] {
  const out = rows
    .map((r) => ({ account: String(r.account).trim(), amount: kronorToOre((r.debit || 0) - (r.credit || 0)) }))
    .filter((r) => r.amount !== 0);
  const diff = out.reduce((s, r) => s + r.amount, 0);
  if (diff !== 0 && Math.abs(diff) <= 2 && out.length > 0) {
    const j = out.reduce((best, r, i) => (Math.abs(r.amount) > Math.abs(out[best]!.amount) && !isPaymentAccount(r.account) ? i : best), 0);
    out[j]!.amount -= diff;
  }
  return out;
}

export interface HistoryVoucher {
  ref: string; // "2024 V22"
  date: string;
  text: string;
  supplier?: string | null; // känd leverantör om verifikationen bokfördes från kön
  rows: DraftRow[];
}

/**
 * Sammanfattar tidigare verifikationer som text, nyast först, en rad per verifikation:
 * `2024 V7 2024-02-20 "IT-tjänster" [Loopia]: 6540 D 747,00; 2640 D 186,75; 2018 K 933,75`
 */
export function historyDigest(vouchers: HistoryVoucher[], max = 300): string {
  return [...vouchers]
    .sort((a, b) => b.date.localeCompare(a.date) || b.ref.localeCompare(a.ref))
    .slice(0, max)
    .map((v) => {
      const rows = v.rows.map((r) => `${r.account} ${r.amount >= 0 ? "D" : "K"} ${formatSek(Math.abs(r.amount))}`).join("; ");
      return `${v.ref} ${v.date} "${v.text}"${v.supplier ? ` [${v.supplier}]` : ""}: ${rows}`;
    })
    .join("\n");
}

/**
 * Kontrollerar Claudes hänvisning till en tidigare verifikation (based_on). Underlaget kan innehålla text som
 * försöker styra förslaget, så hänvisningen godtas bara om verifikationen finns i historiken, och förslaget
 * varnas om det använder konton som den verifikationen inte har.
 */
export function checkBasedOn(basedOn: string | null | undefined, rows: DraftRow[], history: HistoryVoucher[]): { valid: boolean; warnings: string[] } {
  if (!basedOn) return { valid: false, warnings: [] };
  const ref = basedOn.trim();
  const v = history.find((h) => h.ref === ref);
  if (!v) return { valid: false, warnings: [`Förslaget säger sig bygga på ${ref}, men den verifikationen finns inte bland de tidigare. Kontrollera konteringen.`] };
  const had = new Set(v.rows.map((r) => r.account));
  const extra = [...new Set(rows.map((r) => r.account))].filter((a) => !had.has(a));
  return {
    valid: true,
    warnings: extra.length ? [`Förslaget använder ${extra.length === 1 ? "konto" : "konton"} ${extra.join(", ")}, som inte finns på ${ref}. Kontrollera att det stämmer.`] : [],
  };
}
