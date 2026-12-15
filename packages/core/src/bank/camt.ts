import { decodeEntities } from "./table";
import type { BankStatement, BankTransaction } from "./types";
import { parseBankAmount } from "./values";

/**
 * Kontoutdrag i ISO 20022 camt.053 (BkToCstmrStmt), det format som svenska banker
 * erbjuder för företag. Endast bokförda poster (status BOOK) tas med.
 */

interface Node { name: string; attrs: Record<string, string>; children: Node[]; text: string }

/** Liten XML-läsare: element, attribut och text. Namnrymdsprefix tas bort. */
export function parseXml(xml: string): Node {
  const root: Node = { name: "#root", attrs: {}, children: [], text: "" };
  const stack: Node[] = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)([^>]*?)(\/?)>|([^<]+)/g;
  for (const m of xml.matchAll(re)) {
    const top = stack[stack.length - 1]!;
    if (m[1] != null) top.text += m[1];
    else if (m[2]) {
      if (stack.length > 1) stack.pop();
    } else if (m[3]) {
      const attrs: Record<string, string> = {};
      for (const a of m[4]!.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!.replace(/^.*:/, "")] = decodeEntities(a[2] ?? a[3] ?? "");
      const node: Node = { name: m[3].replace(/^.*:/, ""), attrs, children: [], text: "" };
      top.children.push(node);
      if (!m[5]) stack.push(node);
    } else if (m[6] != null) top.text += decodeEntities(m[6]);
  }
  return root;
}

const child = (n: Node | undefined, ...path: string[]): Node | undefined => {
  let cur = n;
  for (const p of path) cur = cur?.children.find((c) => c.name === p);
  return cur;
};
const all = (n: Node | undefined, name: string) => n?.children.filter((c) => c.name === name) ?? [];
const text = (n: Node | undefined, ...path: string[]) => child(n, ...path)?.text.trim() || undefined;
/** Alla noder med ett visst namn, på alla nivåer. */
const deep = (n: Node, name: string, out: Node[] = []): Node[] => {
  for (const c of n.children) {
    if (c.name === name) out.push(c);
    deep(c, name, out);
  }
  return out;
};

const dateOf = (n: Node | undefined) => (text(n, "Dt") ?? text(n, "DtTm"))?.slice(0, 10);
const signed = (n: Node | undefined) => {
  const amt = parseBankAmount(text(n, "Amt") ?? "");
  if (amt == null) return null;
  return text(n, "CdtDbtInd") === "DBIT" ? -amt : amt;
};

export const isCamt = (text: string) => /<(\w+:)?BkToCstmrStmt\b/.test(text.slice(0, 5000));

export function parseCamt053(xml: string): BankStatement {
  const doc = parseXml(xml);
  const stmts = deep(doc, "Stmt");
  if (!stmts.length) throw new Error("Filen ser ut som camt.053 men innehåller inget kontoutdrag (Stmt)");
  const warnings: string[] = [];
  const transactions: BankTransaction[] = [];
  let account: string | undefined;
  let currency: string | undefined;
  let opening: BankStatement["opening"];
  let closing: BankStatement["closing"];
  for (const s of stmts) {
    const acct = child(s, "Acct");
    const id = text(acct, "Id", "IBAN") ?? text(acct, "Id", "Othr", "Id");
    if (account && id && id !== account) warnings.push(`Filen innehåller flera konton (${account}, ${id}). Alla poster läses in på samma bokföringskonto.`);
    account ??= id;
    currency ??= text(acct, "Ccy");
    for (const b of all(s, "Bal")) {
      const code = text(b, "Tp", "CdOrPrtry", "Cd");
      const amount = signed(b);
      const date = dateOf(child(b, "Dt"));
      if (amount == null || !date) continue;
      if ((code === "OPBD" || code === "PRCD") && (!opening || date < opening.date)) opening = { date, amount };
      if ((code === "CLBD") && (!closing || date >= closing.date)) closing = { date, amount };
    }
    for (const e of all(s, "Ntry")) {
      const sts = text(e, "Sts") ?? text(e, "Sts", "Cd");
      if (sts && sts !== "BOOK") continue;
      const amount = signed(e);
      const date = dateOf(child(e, "BookgDt")) ?? dateOf(child(e, "ValDt"));
      if (amount == null || !date) {
        warnings.push("En post utan belopp eller datum hoppades över");
        continue;
      }
      const tx = child(e, "NtryDtls", "TxDtls");
      const parties = child(tx, "RltdPties");
      const name = amount < 0 ? text(parties, "Cdtr", "Nm") ?? text(parties, "Cdtr", "Pty", "Nm") : text(parties, "Dbtr", "Nm") ?? text(parties, "Dbtr", "Pty", "Nm");
      const ustrd = all(child(tx, "RmtInf"), "Ustrd").map((u) => u.text.trim()).filter(Boolean);
      const ref = text(tx, "RmtInf", "Strd", "CdtrRefInf", "Ref") ?? text(tx, "Refs", "EndToEndId");
      const parts = [name, ...ustrd, text(e, "AddtlNtryInf"), text(tx, "AddtlTxInf")].filter((x): x is string => !!x && x !== "NOTPROVIDED");
      const valueDate = dateOf(child(e, "ValDt"));
      transactions.push({
        date,
        ...(valueDate && valueDate !== date ? { valueDate } : {}),
        text: [...new Set(parts)].join(" ") || "(ingen text)",
        reference: ref && ref !== "NOTPROVIDED" ? ref : undefined,
        amount,
        bankRef: text(e, "AcctSvcrRef") ?? text(e, "NtryRef"),
      });
    }
  }
  return { format: "camt053", account, currency, opening, closing, transactions, warnings };
}
