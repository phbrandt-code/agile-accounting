import type { Ore } from "./money";

/** Balanskonton (klass 1–2) har IB/UB. Resultatkonton (klass 3–8) nollställs varje år. */
export function isBalanceAccount(account: string): boolean {
  return account[0] === "1" || account[0] === "2";
}

export interface Row {
  account: string;
  amount: Ore;
}

/** Summerar rader per konto. */
export function sumByAccount(rows: Iterable<Row>): Map<string, Ore> {
  const m = new Map<string, Ore>();
  for (const r of rows) m.set(r.account, (m.get(r.account) ?? 0) + r.amount);
  return m;
}

/** UB för balanskonton = IB + årets rörelser. */
export function closingBalances(opening: Map<string, Ore>, movements: Map<string, Ore>): Map<string, Ore> {
  const ub = new Map<string, Ore>();
  for (const [a, v] of opening) if (isBalanceAccount(a)) ub.set(a, v);
  for (const [a, v] of movements) if (isBalanceAccount(a)) ub.set(a, (ub.get(a) ?? 0) + v);
  return ub;
}

/** Resultat per resultatkonto = årets rörelser. */
export function resultBalances(movements: Map<string, Ore>): Map<string, Ore> {
  const res = new Map<string, Ore>();
  for (const [a, v] of movements) if (!isBalanceAccount(a)) res.set(a, v);
  return res;
}

/** Jämför två saldolistor, där saknat konto räknas som 0. */
export function diffBalances(expected: Map<string, Ore>, actual: Map<string, Ore>): Array<{ account: string; expected: Ore; actual: Ore }> {
  const out: Array<{ account: string; expected: Ore; actual: Ore }> = [];
  const keys = new Set([...expected.keys(), ...actual.keys()]);
  for (const k of [...keys].sort()) {
    const e = expected.get(k) ?? 0;
    const a = actual.get(k) ?? 0;
    if (e !== a) out.push({ account: k, expected: e, actual: a });
  }
  return out;
}

/** Årets resultat = −(summan av resultatkonton). Positivt = vinst. */
export function yearResult(movements: Map<string, Ore>, excludeAccounts: string[] = ["8999"]): Ore {
  let s = 0;
  for (const [a, v] of movements) if (!isBalanceAccount(a) && !excludeAccounts.includes(a)) s += v;
  return s === 0 ? 0 : -s;
}
