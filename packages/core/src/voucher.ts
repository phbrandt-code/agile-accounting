import { formatSek, type Ore } from "./money";

export interface DraftRow {
  account: string;
  amount: Ore; // debet positivt, kredit negativt
  text?: string;
}

export interface DraftVoucher {
  date: string; // YYYY-MM-DD
  text: string;
  rows: DraftRow[];
}

export interface VoucherContext {
  year: { start: string; end: string; locked: boolean };
  /** Kontonummer som finns i företagets kontoplan. */
  accounts: Set<string>;
}

/**
 * Kontrollerar en verifikation innan den bokförs (BFL 5 kap 7 §):
 * datum, text, minst två rader, giltiga konton, inga nollrader och att debet = kredit.
 * Returnerar en lista med fel på svenska. Tom lista = får bokföras.
 */
export function checkVoucher(v: DraftVoucher, ctx: VoucherContext): string[] {
  const errors: string[] = [];
  if (ctx.year.locked) errors.push("Räkenskapsåret är låst");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date) || Number.isNaN(Date.parse(v.date))) errors.push("Ogiltigt datum");
  else if (v.date < ctx.year.start || v.date > ctx.year.end) errors.push(`Datumet ${v.date} ligger utanför räkenskapsåret ${ctx.year.start} – ${ctx.year.end}`);
  if (!v.text.trim()) errors.push("Verifikationen behöver en text som beskriver affärshändelsen");
  if (v.text.length > 200) errors.push("Texten får vara högst 200 tecken");
  if (v.rows.length < 2) errors.push("En verifikation behöver minst två rader");
  v.rows.forEach((r, i) => {
    if (!/^\d{4}$/.test(r.account)) errors.push(`Rad ${i + 1}: kontonumret ska ha fyra siffror`);
    else if (!ctx.accounts.has(r.account)) errors.push(`Rad ${i + 1}: konto ${r.account} finns inte i kontoplanen`);
    if (!Number.isInteger(r.amount)) errors.push(`Rad ${i + 1}: ogiltigt belopp`);
    else if (r.amount === 0) errors.push(`Rad ${i + 1}: beloppet får inte vara 0`);
  });
  const sum = v.rows.reduce((s, r) => s + (Number.isInteger(r.amount) ? r.amount : 0), 0);
  if (sum !== 0) errors.push(`Debet och kredit skiljer sig med ${formatSek(Math.abs(sum))} kr`);
  return errors;
}

/** Rader för en annullering: samma konton med omvänt tecken. */
export function reversalRows(rows: DraftRow[]): DraftRow[] {
  return rows.map((r) => ({ ...r, amount: r.amount === 0 ? 0 : -r.amount }));
}

/**
 * Tolkar ett belopp som en användare skriver: "1 234,50", "1234.5", "-12".
 * Returnerar öre eller null om det inte går att tolka.
 */
export function parseUserAmount(text: string): Ore | null {
  const s = text.replace(/[\s ]/g, "").replace(/kr$/i, "").replace(",", ".");
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
  const neg = s.startsWith("-");
  const [kr, ore = ""] = s.replace("-", "").split(".");
  const v = Number(kr) * 100 + Number(ore.padEnd(2, "0"));
  return v === 0 ? 0 : neg ? -v : v;
}
