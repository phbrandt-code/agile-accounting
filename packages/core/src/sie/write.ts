import { encodeCp437 } from "../cp437";
import { formatAmount } from "../money";
import type { IsoDate, SieBalance, SieFile, SieTransaction } from "./types";

const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const d = (iso: IsoDate) => iso.replace(/-/g, "");

function trans(tag: string, t: SieTransaction): string {
  const objs = `{${t.objects.map(([dim, obj]) => `${dim} ${q(obj)}`).join(" ")}}`;
  const parts = [tag, t.account, objs, formatAmount(t.amount)];
  // Valfria fält skrivs bara om något senare fält finns.
  const tail: string[] = [t.date ? d(t.date) : '""', t.text !== undefined ? q(t.text) : '""', t.quantity !== undefined ? String(t.quantity) : '""', t.sign ? q(t.sign) : '""'];
  while (tail.length && tail[tail.length - 1] === '""') tail.pop();
  return `\t${[...parts, ...tail].join(" ")}`;
}

const bal = (tag: string, b: SieBalance) => `${tag} ${b.yearIndex} ${b.account} ${formatAmount(b.amount)}`;

export interface WriteOptions {
  programName?: string;
  programVersion?: string;
  generated?: IsoDate;
}

/** Skriver SIE 4 (eller lägre typ om inga verifikationer finns) som text med CRLF. */
export function writeSieText(file: SieFile, opts: WriteOptions = {}): string {
  const out: string[] = [];
  const type = file.vouchers.length > 0 ? 4 : file.sieType ?? 3;
  out.push("#FLAGGA 0");
  out.push(`#PROGRAM ${q(opts.programName ?? "AgileAccounting")} ${opts.programVersion ?? "0.1"}`);
  out.push("#FORMAT PC8");
  out.push(`#GEN ${d(opts.generated ?? new Date().toISOString().slice(0, 10))}`);
  out.push(`#SIETYP ${type}`);
  if (file.orgNr) out.push(`#ORGNR ${file.orgNr}`);
  if (file.companyName) out.push(`#FNAMN ${q(file.companyName)}`);
  if (file.companyType) out.push(`#FTYP ${file.companyType}`);
  for (const y of [...file.years].sort((a, b) => b.index - a.index)) out.push(`#RAR ${y.index} ${d(y.start)} ${d(y.end)}`);
  if (file.chartType) out.push(`#KPTYP ${file.chartType}`);
  if (file.currency) out.push(`#VALUTA ${file.currency}`);
  const accounts = [...file.accounts.values()].sort((a, b) => a.number.localeCompare(b.number));
  for (const a of accounts) out.push(`#KONTO ${a.number} ${q(a.name)}`);
  for (const a of accounts) if (a.type) out.push(`#KTYP ${a.number} ${a.type}`);
  for (const a of accounts) if (a.sru) out.push(`#SRU ${a.number} ${a.sru}`);
  for (const b of file.openingBalances) out.push(bal("#IB", b));
  for (const b of file.closingBalances) out.push(bal("#UB", b));
  for (const b of file.results) out.push(bal("#RES", b));
  for (const v of file.vouchers) {
    const head = [`#VER ${q(v.series)} ${q(v.number)} ${d(v.date)} ${q(v.text)}`];
    if (v.registeredAt) head.push(d(v.registeredAt));
    if (v.sign) head.push(q(v.sign));
    out.push(head.join(" "));
    out.push("{");
    for (const r of v.rows) out.push(trans("#TRANS", r));
    for (const r of v.supplementaryRows) out.push(trans(`#${r.kind}`, r));
    out.push("}");
  }
  return out.join("\r\n") + "\r\n";
}

export function writeSie(file: SieFile, opts: WriteOptions = {}): Uint8Array {
  return encodeCp437(writeSieText(file, opts));
}
