import { isCamt, parseCamt053 } from "./camt";
import { decodeText, readTable } from "./table";
import type { BankStatement, BankTransaction } from "./types";
import { parseBankAmount, parseBankDate } from "./values";

/**
 * Läser ett kontoutdrag från banken: camt.053 (XML), CSV/textfil, HTML-tabell ("Excel") eller .xlsx.
 * Kolumnerna hittas på rubrikerna, så att de vanliga svenska bankernas exporter fungerar
 * (Handelsbanken, SEB, Swedbank, Nordea, Länsförsäkringar, Danske Bank, ICA Banken m.fl.).
 */
export async function parseBankStatement(bytes: Uint8Array): Promise<BankStatement> {
  if (bytes.length === 0) throw new Error("Filen är tom");
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)
    throw new Error("Det här är en PDF. Exportera kontoutdraget som fil i stället (CSV, Excel eller camt.053) från internetbanken.");
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    const head = decodeText(bytes.subarray(0, 4096));
    if (/^\s*</.test(head) && isCamt(head)) return sortStatement(parseCamt053(decodeText(bytes)));
  }
  const { kind, rows } = await readTable(bytes);
  return sortStatement({ ...parseTable(rows), format: kind });
}

/** Normaliserar en rubrik: gemener, utan diakritiska tecken och skiljetecken. */
const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");

type Field = "date" | "transactionDate" | "valueDate" | "amount" | "credit" | "debit" | "balance" | "text" | "reference" | "currency";

/** Rubriker per fält, i prioritetsordning. Jämförs efter norm(). */
const HEADERS: Record<Field, string[]> = {
  date: ["reskontradatum", "bokforingsdag", "bokforingsdatum", "bokfortdatum", "bokford", "bokfdag", "bokforingsdagen", "datum", "date", "bookingdate"],
  transactionDate: ["transaktionsdatum", "transaktionsdag", "kopdatum", "transactiondate"],
  valueDate: ["valutadatum", "valutadag", "valuedate"],
  amount: ["belopp", "beloppsek", "beloppkr", "beloppisek", "summa", "amount"],
  credit: ["insattning", "insattningar", "inbetalning", "kredit", "in", "credit"],
  debit: ["uttag", "utbetalning", "debet", "ut", "debit"],
  balance: ["saldo", "bokfortsaldo", "saldosek", "balans", "balance", "disponibeltbelopp"],
  text: ["text", "beskrivning", "transaktionstext", "textmottagare", "rubrik", "meddelande", "namn", "mottagare", "avsandare", "specifikation", "transaktionstyp", "typ", "description"],
  reference: ["referens", "referensnr", "referensnummer", "verifikationsnummer", "ocr", "ocrnummer", "reference"],
  currency: ["valuta", "currency"],
};

function mapHeader(cells: string[]): Partial<Record<Field, number[]>> | null {
  const n = cells.map(norm);
  const out: Partial<Record<Field, number[]>> = {};
  const used = new Set<number>();
  // Fält med en kolumn: ta den rubrik som står först i prioritetslistan.
  for (const f of ["date", "transactionDate", "valueDate", "amount", "credit", "debit", "balance", "reference", "currency"] as Field[]) {
    for (const h of HEADERS[f]) {
      const i = n.findIndex((x, j) => x === h && !used.has(j));
      if (i >= 0) {
        out[f] = [i];
        used.add(i);
        break;
      }
    }
  }
  // Text kan bestå av flera kolumner (Nordea: Avsändare, Mottagare, Namn, Rubrik, Meddelande).
  const text = n.map((x, j) => (HEADERS.text.includes(x) && !used.has(j) ? j : -1)).filter((j) => j >= 0);
  if (text.length) out.text = text;
  if (!out.date && out.transactionDate) (out.date = out.transactionDate), delete out.transactionDate;
  if (!out.date || !(out.amount || out.credit || out.debit)) return null;
  return out;
}

/**
 * Ett eventuellt kontonummer i raderna före rubrikraden, t.ex. Handelsbankens
 * "Stormhatt 963 917 978" + "Clearingnummer: 6115" eller "Konto: 6000-123 456 789".
 */
function accountFromPreamble(rows: string[][]): string | undefined {
  const cells = rows.flat().map((c) => c.trim()).filter((c) => c && !/\d{4}-\d{2}-\d{2}/.test(c) && !/saldo|belopp|period/i.test(c));
  const clearing = cells.map((c) => /clearing(?:nummer|nr)?\.?\s*:?\s*(\d{4,5})\b/i.exec(c)?.[1]).find(Boolean);
  let account: string | undefined;
  for (const c of cells) {
    if (/clearing/i.test(c)) continue;
    const m = /konto(?:nummer|nr)?\.?\s*:?\s*(\d[\d\s-]{5,}\d)/i.exec(c) ?? /(?:^|\D)(\d{2,5}[\s-]?\d{3}[\s-]?\d{3}(?:[\s-]?\d{1,3})?)(?:\D|$)/.exec(c);
    if (m) {
      account = m[1]!.replace(/\s+/g, " ").trim();
      break;
    }
  }
  if (account && clearing && !account.replace(/\D/g, "").startsWith(clearing)) return `${clearing}-${account}`;
  return account ?? (clearing ? `clearing ${clearing}` : undefined);
}

export function parseTable(rows: string[][]): Omit<BankStatement, "format"> {
  let headerIdx = -1;
  let map: Partial<Record<Field, number[]>> | null = null;
  for (let i = 0; i < Math.min(rows.length, 40) && !map; i++) {
    map = mapHeader(rows[i]!);
    if (map) headerIdx = i;
  }
  if (!map) throw new Error("Hittar ingen rubrikrad med datum och belopp i filen. Kontrollera att det är ett kontoutdrag (transaktioner) och inte en sammanställning.");
  const header = rows[headerIdx]!;
  const columns: Record<string, string> = {};
  for (const [f, idx] of Object.entries(map)) columns[f] = idx.map((i) => header[i]).join(" + ");

  const warnings: string[] = [];
  const cell = (r: string[], f: Field) => (map![f] ? r[map![f]![0]!] ?? "" : "");
  const transactions: BankTransaction[] = [];
  let skipped = 0;
  const currencies = new Set<string>();
  for (const r of rows.slice(headerIdx + 1)) {
    const date = parseBankDate(cell(r, "date"));
    let amount: number | null = null;
    if (map.amount) amount = parseBankAmount(cell(r, "amount"));
    else {
      const cr = parseBankAmount(cell(r, "credit")) ?? 0;
      const db = parseBankAmount(cell(r, "debit")) ?? 0;
      amount = cell(r, "credit") || cell(r, "debit") ? Math.abs(cr) - Math.abs(db) : null;
    }
    if (!date || amount == null) {
      // Summeringsrader och tomma rader efter tabellen.
      if (/\d/.test(cell(r, "date"))) skipped++;
      continue;
    }
    const texts = (map.text ?? []).map((i) => r[i] ?? "").filter(Boolean);
    const cur = cell(r, "currency");
    if (cur) currencies.add(cur.toUpperCase());
    const bal = map.balance ? parseBankAmount(cell(r, "balance")) : null;
    const td = map.transactionDate ? parseBankDate(cell(r, "transactionDate")) : null;
    const vd = map.valueDate ? parseBankDate(cell(r, "valueDate")) : null;
    transactions.push({
      date,
      ...(td && td !== date ? { transactionDate: td } : {}),
      ...(vd && vd !== date ? { valueDate: vd } : {}),
      text: [...new Set(texts)].join(" ").replace(/\s+/g, " ").trim() || "(ingen text)",
      ...(cell(r, "reference") ? { reference: cell(r, "reference") } : {}),
      amount,
      ...(bal != null ? { balance: bal } : {}),
    });
  }
  if (skipped) warnings.push(`${skipped} rad${skipped === 1 ? "" : "er"} utan giltigt datum eller belopp hoppades över (till exempel summeringsrader).`);
  if (!transactions.length) throw new Error("Filen innehåller inga transaktioner som gick att läsa");
  if (currencies.size > 1) warnings.push(`Filen innehåller flera valutor (${[...currencies].join(", ")}).`);
  return { account: accountFromPreamble(rows.slice(0, headerIdx)), currency: [...currencies][0], transactions, warnings, columns };
}

/**
 * Sorterar posterna äldst först. Banker listar ofta nyast först; ordningen inom en dag behålls
 * (vänds om filen var i fallande ordning) så att saldot går att följa.
 */
function sortStatement(s: BankStatement): BankStatement {
  const t = s.transactions;
  const descending = t.length > 1 && t[0]!.date > t[t.length - 1]!.date;
  const ordered = descending ? [...t].reverse() : [...t];
  const indexed = ordered.map((x, i) => ({ x, i }));
  indexed.sort((a, b) => a.x.date.localeCompare(b.x.date) || a.i - b.i);
  const transactions = indexed.map((y) => y.x);
  let { opening, closing } = s;
  // Saldo per rad ger in- och utgående saldo om filen inte anger dem separat.
  const first = transactions[0];
  const last = transactions[transactions.length - 1];
  if (!opening && first?.balance != null) opening = { date: first.date, amount: first.balance - first.amount };
  if (!closing && last?.balance != null) closing = { date: last.date, amount: last.balance };
  if (first && last && first.balance != null && last.balance != null) {
    const sum = transactions.reduce((a, x) => a + x.amount, 0);
    if (opening!.amount + sum !== closing!.amount)
      s.warnings.push("Saldot i filen går inte ihop med summan av posterna. Kontrollera att hela perioden är med och att inga rader saknas.");
  }
  return { ...s, transactions, opening, closing };
}
