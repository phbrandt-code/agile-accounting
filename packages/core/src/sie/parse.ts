import { decodeCp437 } from "../cp437";
import { parseAmount } from "../money";
import { tokenizeLine, type Token } from "./tokenize";
import type { IsoDate, SieBalance, SieFile, SieTransaction, SieVoucher } from "./types";

/** "20240131" -> "2024-01-31" */
export function sieDate(s: string): IsoDate {
  if (!/^\d{8}$/.test(s)) throw new Error(`Ogiltigt datum: "${s}"`);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/**
 * Avkodar filens bytes. SIE ska vara PC8 (CP437) men en del program skriver
 * UTF-8 eller Latin-1, så vi känner av det.
 */
export function decodeSie(bytes: Uint8Array): string {
  // UTF-8 BOM
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const fmt = /#FORMAT\s+(\S+)/.exec(head)?.[1]?.toUpperCase();
  if (fmt === "UTF8" || fmt === "UTF-8") return new TextDecoder("utf-8").decode(bytes);
  // Giltig UTF-8 med åäö är ett starkt tecken på UTF-8 trots PC8-flagga.
  try {
    const utf8 = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (/[åäöÅÄÖ]/.test(utf8)) return utf8;
  } catch {
    /* inte UTF-8 */
  }
  return decodeCp437(bytes);
}

const word = (t: Token | undefined): string | undefined => (t?.kind === "word" ? t.value : undefined);

function parseTrans(tokens: Token[], line: number): SieTransaction {
  // #TRANS kontonr {objektlista} belopp transdat transtext kvantitet sign
  const account = word(tokens[1]);
  if (!account) throw new Error(`Rad ${line}: #TRANS saknar konto`);
  let idx = 2;
  let objects: Array<[string, string]> = [];
  const maybeList = tokens[idx];
  if (maybeList?.kind === "list") {
    for (let k = 0; k + 1 < maybeList.items.length; k += 2) objects.push([maybeList.items[k]!, maybeList.items[k + 1]!]);
    idx++;
  }
  const amountText = word(tokens[idx++]);
  if (amountText === undefined) throw new Error(`Rad ${line}: #TRANS saknar belopp`);
  const t: SieTransaction = { account, objects, amount: parseAmount(amountText) };
  const date = word(tokens[idx++]);
  if (date) t.date = sieDate(date);
  const text = word(tokens[idx++]);
  if (text) t.text = text;
  const qty = word(tokens[idx++]);
  if (qty) t.quantity = Number(qty.replace(",", "."));
  const sign = word(tokens[idx++]);
  if (sign) t.sign = sign;
  return t;
}

/** Tolkar en SIE-fil (typ 1–4). Kastar inte på enskilda fel utan samlar dem i warnings. */
export function parseSie(input: Uint8Array | string): SieFile {
  const text = typeof input === "string" ? input : decodeSie(input);
  const file: SieFile = {
    years: [],
    accounts: new Map(),
    openingBalances: [],
    closingBalances: [],
    results: [],
    vouchers: [],
    unknownTags: new Map(),
    warnings: [],
  };
  const lines = text.split(/\r?\n/);
  let current: SieVoucher | null = null;
  let inBlock = false;

  const balance = (t: Token[], ln: number): SieBalance => {
    const yearIndex = Number(word(t[1]));
    const account = word(t[2]);
    // #RES saknar objektlista, #IB/#UB likaså i SIE 4 (#OIB/#OUB har objekt).
    const amount = word(t[3]);
    if (!account || amount === undefined || Number.isNaN(yearIndex)) {
      throw new Error(`Rad ${ln}: ofullständig saldorad`);
    }
    const b: SieBalance = { yearIndex, account, amount: parseAmount(amount) };
    const q = word(t[4]);
    if (q) b.quantity = Number(q.replace(",", "."));
    return b;
  };

  for (let i = 0; i < lines.length; i++) {
    const ln = i + 1;
    const raw = lines[i]!.trim();
    if (!raw) continue;
    if (raw === "{") {
      if (!current) file.warnings.push({ level: "error", code: "parse", message: "Block utan #VER", line: ln });
      else inBlock = true;
      continue;
    }
    let tokens: Token[];
    try {
      tokens = tokenizeLine(raw);
    } catch (e) {
      file.warnings.push({ level: "error", code: "tokenize", message: String(e), line: ln });
      continue;
    }
    const tag = word(tokens[0]);
    if (!tag) continue;

    try {
      if (tag === "}") {
        if (current) file.vouchers.push(current);
        current = null;
        inBlock = false;
        continue;
      }
      if (inBlock && current) {
        if (tag === "#TRANS") current.rows.push(parseTrans(tokens, ln));
        else if (tag === "#BTRANS" || tag === "#RTRANS")
          current.supplementaryRows.push({ ...parseTrans(tokens, ln), kind: tag.slice(1) as "BTRANS" | "RTRANS" });
        else file.unknownTags.set(tag, (file.unknownTags.get(tag) ?? 0) + 1);
        continue;
      }

      switch (tag) {
        case "#FLAGGA":
          file.flag = Number(word(tokens[1]));
          break;
        case "#PROGRAM":
          file.program = { name: word(tokens[1]) ?? "", version: word(tokens[2]) ?? "" };
          break;
        case "#FORMAT":
          file.format = word(tokens[1]);
          break;
        case "#GEN": {
          const d = word(tokens[1]);
          if (d) file.generated = { date: sieDate(d), sign: word(tokens[2]) };
          break;
        }
        case "#SIETYP":
          file.sieType = Number(word(tokens[1]));
          break;
        case "#ORGNR":
          file.orgNr = word(tokens[1]);
          break;
        case "#FNAMN":
          file.companyName = word(tokens[1]);
          break;
        case "#FTYP":
          file.companyType = word(tokens[1]);
          break;
        case "#KPTYP":
          file.chartType = word(tokens[1]);
          break;
        case "#VALUTA":
          file.currency = word(tokens[1]);
          break;
        case "#RAR": {
          const idx = Number(word(tokens[1]));
          file.years.push({ index: idx, start: sieDate(word(tokens[2])!), end: sieDate(word(tokens[3])!) });
          break;
        }
        case "#KONTO": {
          const nr = word(tokens[1])!;
          const prev = file.accounts.get(nr);
          file.accounts.set(nr, { ...prev, number: nr, name: word(tokens[2]) ?? "" });
          break;
        }
        case "#KTYP": {
          const nr = word(tokens[1])!;
          const prev = file.accounts.get(nr) ?? { number: nr, name: "" };
          prev.type = word(tokens[2]) as "T" | "S" | "K" | "I";
          file.accounts.set(nr, prev);
          break;
        }
        case "#SRU": {
          const nr = word(tokens[1])!;
          const prev = file.accounts.get(nr) ?? { number: nr, name: "" };
          prev.sru = word(tokens[2]);
          file.accounts.set(nr, prev);
          break;
        }
        case "#IB":
          file.openingBalances.push(balance(tokens, ln));
          break;
        case "#UB":
          file.closingBalances.push(balance(tokens, ln));
          break;
        case "#RES":
          file.results.push(balance(tokens, ln));
          break;
        case "#VER": {
          const date = word(tokens[3]);
          if (!date) throw new Error("#VER saknar datum");
          const reg = word(tokens[5]);
          current = {
            series: word(tokens[1]) ?? "",
            number: word(tokens[2]) ?? "",
            date: sieDate(date),
            text: word(tokens[4]) ?? "",
            registeredAt: reg ? sieDate(reg) : undefined,
            sign: word(tokens[6]),
            rows: [],
            supplementaryRows: [],
            line: ln,
          };
          break;
        }
        default:
          file.unknownTags.set(tag, (file.unknownTags.get(tag) ?? 0) + 1);
      }
    } catch (e) {
      file.warnings.push({ level: "error", code: "parse", message: (e as Error).message, line: ln });
    }
  }
  if (current) {
    file.warnings.push({ level: "error", code: "unclosed", message: `Verifikation ${current.series}${current.number} saknar avslutande }`, line: current.line });
  }
  return file;
}
