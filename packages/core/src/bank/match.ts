import type { Ore } from "../money";
import { scaleRows, type HistoryVoucher } from "../suggest";
import { SOURCES, templateById, type Source } from "../templates";
import { applyTemplate } from "../rules";
import type { DraftRow } from "../voucher";
import type { BankTransaction } from "./types";

/**
 * Avstämning av kontoutdraget mot bokföringen: vilka poster är redan bokförda, vilka har ett
 * underlag i kön, och förslag på kontering för resten.
 */

/** Nyckel som känner igen samma post när överlappande filer läses in. n = ordningsnummer bland likadana poster samma dag. */
export function bankFingerprint(t: BankTransaction, n: number): string {
  if (t.bankRef) return `ref:${t.bankRef}`;
  const text = t.text.toLowerCase().replace(/\s+/g, " ").trim();
  return `${t.date}|${t.amount}|${text}|${t.balance ?? ""}|${n}`;
}

/** Fingeravtryck för alla poster i en fil. */
export function bankFingerprints(ts: BankTransaction[]): string[] {
  const seen = new Map<string, number>();
  return ts.map((t) => {
    const base = bankFingerprint(t, 0);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? bankFingerprint(t, n) : base;
  });
}

const days = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);

/** Ord som säger något om motparten (inte bankens egna standardord). */
const STOP = new Set([
  "ab", "hb", "kb", "inc", "ltd", "the", "och", "for", "med", "kortkop", "kort", "kop", "betalning", "betaln", "bet", "bg", "pg", "bankgiro", "plusgiro",
  "overforing", "overf", "insattning", "uttag", "autogiro", "swish", "inrikes", "utrikes", "sek", "moms", "varor", "inkop", "faktura", "ocr", "ref", "debitering", "kredit",
  "lon", "betalt", "ink", "utl", "res", "reserverat", "aterbetalning", "avgifter", "avgift",
]);

export function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP.has(w)),
  );
}

const overlap = (a: Set<string>, b: Set<string>) => {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n;
};

/** En bokförd verifikation med rad på bankkontot. */
export interface BookedBankRow { id: string; ref: string; date: string; text: string; amount: Ore }
/** Ett underlag i kön som väntar på bokföring. */
export interface OpenDocument { id: string; date: string | null; supplier: string | null; description: string | null; total: Ore }

export interface MatchOptions {
  /** Hur många dagar före bankdagen verifikationen eller underlaget får vara daterat (fakturadatum före betalning). */
  before: number;
  /** Hur många dagar efter. */
  after: number;
}
export const VOUCHER_WINDOW: MatchOptions = { before: 40, after: 10 };
export const DOCUMENT_WINDOW: MatchOptions = { before: 60, after: 7 };

/** Avstånd i dagar (närmast av bokföringsdag och transaktionsdag), eller null om datumet ligger utanför fönstret. */
function inWindow(tx: BankTransaction, date: string, w: MatchOptions): number | null {
  const signed = days(date, tx.date);
  if (signed < -w.before || signed > w.after) return null;
  return Math.min(...[tx.date, tx.transactionDate].filter((x): x is string => !!x).map((x) => Math.abs(days(date, x))));
}

/** Verifikationer med samma belopp på bankkontot, bästa först (närmast i datum, liknande text). */
export function voucherCandidates<T extends BookedBankRow>(tx: BankTransaction, rows: T[], w = VOUCHER_WINDOW): T[] {
  const tt = tokens(tx.text);
  return rows
    .filter((r) => r.amount === tx.amount)
    .map((r) => ({ r, d: inWindow(tx, r.date, w), o: overlap(tt, tokens(r.text)) }))
    .filter((x): x is { r: T; d: number; o: number } => x.d != null)
    .sort((a, b) => a.d - a.o * 3 - (b.d - b.o * 3))
    .map((x) => x.r);
}

/** Underlag i kön vars belopp är lika med uttaget. */
export function documentCandidates<T extends OpenDocument>(tx: BankTransaction, docs: T[], w = DOCUMENT_WINDOW): T[] {
  if (tx.amount >= 0) return [];
  const tt = tokens(tx.text);
  return docs
    .filter((d) => d.total === -tx.amount)
    .map((d) => ({ d, days: d.date ? inWindow(tx, d.date, w) : 0, o: overlap(tt, tokens(`${d.supplier ?? ""} ${d.description ?? ""}`)) }))
    .filter((x): x is { d: T; days: number; o: number } => x.days != null)
    .sort((a, b) => a.days - a.o * 3 - (b.days - b.o * 3))
    .map((x) => x.d);
}

/**
 * Säkra par: posten har exakt en verifikation med samma belopp inom ±`maxDays` dagar,
 * och verifikationen har exakt en sådan post. Dessa kan kopplas utan att användaren väljer.
 */
export function uniquePairs<T extends BookedBankRow>(txs: (BankTransaction & { id: string })[], rows: T[], maxDays = 5): Map<string, T> {
  const w = { before: maxDays, after: maxDays };
  const byTx = new Map(txs.map((t) => [t.id, voucherCandidates(t, rows, w)]));
  const count = new Map<string, number>();
  for (const c of byTx.values()) for (const r of c) count.set(r.id, (count.get(r.id) ?? 0) + 1);
  const out = new Map<string, T>();
  for (const [id, c] of byTx) if (c.length === 1 && count.get(c[0]!.id) === 1) out.set(id, c[0]!);
  return out;
}

export interface BankSuggestion {
  /** history = som en tidigare verifikation, rule = inbyggd regel för bankhändelser. */
  level: "history" | "rule";
  text: string;
  based_on: string | null;
  rows: DraftRow[];
  note: string;
  warnings: string[];
  sources: Source[];
}

interface BankRule {
  id: string;
  name: string;
  test: (text: string, amount: Ore) => boolean;
  account: string;
  note: string;
  warn?: string;
  template?: string;
  sources: Source[];
}

const has = (re: RegExp) => (t: string) => re.test(t);

/** Bankhändelser som inte behöver något annat underlag än kontoutdraget. */
export const BANK_RULES: BankRule[] = [
  { id: "ranta_in", name: "Ränteintäkt", test: (t, a) => a > 0 && has(/r[aä]nta|r[aä]nteint|r[aä]nte\b|interest/i)(t), account: "8311", note: "Ränta på bankkonto är ränteintäkt och momsfri.", sources: [SOURCES.bas] },
  { id: "ranta_ut", name: "Räntekostnad", test: (t, a) => a < 0 && has(/r[aä]nta|r[aä]ntekostn|interest/i)(t), account: "8420", note: "Ränta till banken är räntekostnad och momsfri.", sources: [SOURCES.bas] },
  { id: "skattekonto", name: "Skattekontot", test: has(/skatteverket|skattekonto|\bskv\b|skatt\b|f-?skatt|prel(iminär)?\s*skatt/i), account: "1630", note: "Betalning till eller från skattekontot bokförs mot 1630 Skattekonto. Preliminärskatt för enskild firma är privat och bokförs i stället som eget uttag (2013).", warn: "Kontrollera om det är moms/arbetsgivaravgift (1630) eller din egen preliminärskatt (2013 eget uttag).", sources: [SOURCES.bas] },
  { id: "bankavgift", name: "Bankavgift", test: (t, a) => a < 0 && has(/avgift|pris\b|årsavgift|kontoavgift|paketavgift|kortavgift|bankkostnad|fee\b/i)(t) && !has(/avr[aä]kningsnota|zettle|izettle|klarna|stripe|paypal|sumup/i)(t), account: "6570", template: "bankavgift", note: "Bankavgifter är momsfria.", sources: [SOURCES.bas] },
];

/**
 * Förslag på kontering för en bankpost:
 * 1. En tidigare verifikation på bankkontot med samma motpart (ord i texten) och samma riktning.
 * 2. Annars en tidigare verifikation med exakt samma belopp och riktning (återkommande betalning).
 * 3. Annars en inbyggd regel för bankhändelser (ränta, avgifter, skattekontot).
 */
export function suggestBankPosting(tx: BankTransaction, bankAccount: string, history: HistoryVoucher[]): BankSuggestion | null {
  const sign = Math.sign(tx.amount);
  const tt = tokens(tx.text);
  type Scored = { v: HistoryVoucher; o: number; same: boolean };
  const candidates: Scored[] = [];
  for (const v of history) {
    const bank = v.rows.filter((r) => r.account === bankAccount).reduce((s, r) => s + r.amount, 0);
    if (Math.sign(bank) !== sign || v.rows.length < 2) continue;
    // Bara enkla verifikationer: en bankrad, inga andra betalkonton (inte överföringar mellan konton eller avräkningar med flera betalningar).
    if (v.rows.filter((r) => r.account === bankAccount).length !== 1) continue;
    const o = overlap(tt, tokens(`${v.text} ${v.supplier ?? ""}`));
    const same = bank === tx.amount;
    if (o > 0 || same) candidates.push({ v, o, same });
  }
  candidates.sort((a, b) => b.o - a.o || Number(b.same) - Number(a.same) || b.v.date.localeCompare(a.v.date));
  const best = candidates[0];
  if (best) {
    const rows = scaleRows(best.v.rows, Math.abs(tx.amount));
    const bankRow = rows.find((r) => r.account === bankAccount);
    if (bankRow && bankRow.amount === tx.amount && rows.reduce((s, r) => s + r.amount, 0) === 0) {
      const why = best.o > 0 ? "samma motpart" : "samma belopp";
      const vat = rows.some((r) => /^26[1-4]\d$/.test(r.account));
      return {
        level: "history",
        text: best.v.text,
        based_on: best.v.ref,
        rows,
        note: `Som ${best.v.ref} (${why}).`,
        warnings: vat && tx.amount < 0 ? ["Förslaget drar av moms. Momsavdrag kräver ett kvitto eller en faktura: ladda upp underlaget och koppla det, eller kontrollera att det redan finns."] : [],
        sources: [SOURCES.bas],
      };
    }
  }
  for (const r of BANK_RULES) {
    if (!r.test(tx.text, tx.amount)) continue;
    const t = r.template ? templateById(r.template) : undefined;
    const rows = t
      ? applyTemplate(t, { date: tx.date, total: Math.abs(tx.amount), vat: 0, paymentAccount: bankAccount }).rows
      : [{ account: bankAccount, amount: tx.amount }, { account: r.account, amount: -tx.amount }];
    return { level: "rule", text: `${r.name}: ${tx.text}`.slice(0, 200), based_on: null, rows, note: r.note, warnings: r.warn ? [r.warn] : [], sources: t?.sources ?? r.sources };
  }
  return null;
}
