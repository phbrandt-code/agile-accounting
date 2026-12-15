import { activeVouchers, isAccrualAccount, isEquitySubAccount, type ClosingVoucher } from "./closing";
import { diffBalances, isBalanceAccount, type Row } from "./ledger";
import type { Ore } from "./money";

/**
 * Årsöppning: de första verifikationerna i ett nytt räkenskapsår, utifrån förra årets bokslut
 * och hur tidigare år har öppnats.
 *
 * - Ingående balanser ska vara förra årets utgående (BFL 6 kap, balanskontinuitet).
 * - Eget kapital: förra årets uttag, insättningar och resultat (2011–2099) förs till 2010.
 * - Periodiseringar: ingående saldo på 17xx/29xx återförs mot samma konton som när de bokades.
 *
 * Förslagen räknas som det som återstår: finns redan en nollställning eller återföring bokförd
 * (t.ex. innan ingående balanser uppdaterades) föreslås bara skillnaden.
 */

export interface OpeningYear {
  start: string;
  end: string;
  vouchers: ClosingVoucher[];
}

export interface OpeningInput {
  start: string;
  end: string;
  /** Årets ingående balanser. */
  opening: Map<string, Ore>;
  /** Årets verifikationer. */
  vouchers: ClosingVoucher[];
  /** Tidigare år, äldst först. Det sista är föregående år. */
  history: OpeningYear[];
}

export interface OpeningSource {
  year: string;
  ref: string;
  date: string;
  text: string;
}

export interface OpeningStep {
  key: "equity_reset" | "accrual_reversal";
  title: string;
  explanation: string;
  date: string;
  text: string;
  /** Det som återstår att bokföra. Tom när steget är klart. Ett tomt kontonummer betyder att motkontot inte kunde hittas. */
  rows: Row[];
  status: "todo" | "partial" | "done";
  /** Verifikationer i året som redan gör (en del av) steget. */
  done: Array<{ ref: string; text: string }>;
  /** Var mönstret kommer ifrån (tidigare års verifikationer). */
  sources: OpeningSource[];
}

const nonZero = (rows: Row[]) => rows.filter((r) => r.amount !== 0);

/** Slår ihop rader per konto, i den ordning kontona först förekommer. */
function merge(rows: Row[]): Row[] {
  const m = new Map<string, Ore>();
  for (const r of rows) m.set(r.account, (m.get(r.account) ?? 0) + r.amount);
  return nonZero([...m].map(([account, amount]) => ({ account, amount })));
}

const src = (y: OpeningYear, v: ClosingVoucher): OpeningSource => ({ year: y.start.slice(0, 4), ref: v.ref, date: v.date, text: v.text });

/** Verifikationer som för eget kapital till 2010 vid årets början. */
export function isEquityReset(v: ClosingVoucher, start: string) {
  if (!v.rows.some((r) => r.account === "2010")) return false;
  if (/nollst/i.test(v.text)) return true;
  return v.date === start && v.rows.every((r) => r.account === "2010" || isEquitySubAccount(r.account));
}

/** Föreslagna verifikationer för årets början, i den ordning de bokförs. */
export function openingSteps(input: OpeningInput): OpeningStep[] {
  const active = activeVouchers(input.vouchers);
  const steps: OpeningStep[] = [];
  const prevYear = input.history.at(-1);

  // 1. Nollställning av eget kapital.
  const resets = active.filter((v) => isEquityReset(v, input.start));
  const moved = new Map<string, Ore>();
  for (const v of resets) for (const r of v.rows) if (r.account !== "2010") moved.set(r.account, (moved.get(r.account) ?? 0) + r.amount);
  const eqAccounts = new Set([...[...input.opening.keys()].filter(isEquitySubAccount), ...moved.keys()]);
  const eqRows = nonZero([...eqAccounts].sort().map((account) => ({ account, amount: -(input.opening.get(account) ?? 0) - (moved.get(account) ?? 0) })));
  if (eqRows.length || resets.length) {
    const sum = eqRows.reduce((s, r) => s + r.amount, 0);
    const rows = nonZero([...eqRows, { account: "2010", amount: -sum }]);
    const status = rows.length === 0 ? "done" : resets.length ? "partial" : "todo";
    const earlier = input.history
      .flatMap((y) => activeVouchers(y.vouchers).filter((v) => isEquityReset(v, y.start)).map((v) => ({ y, v })))
      .at(-1);
    steps.push({
      key: "equity_reset",
      title: status === "partial" ? "Nollställ eget kapital, tillägg" : "Nollställ eget kapital",
      explanation:
        status === "partial"
          ? "Eget kapital är redan nollställt, men de ingående balanserna har ändrats sedan dess. Skillnaden förs över till 2010."
          : "Förra årets uttag, insättningar och resultat (2011–2099) förs över till eget kapital 2010.",
      date: input.start,
      text: status === "partial" ? "Nollställning eget kapital, tillägg" : earlier?.v.text.replace(/^Nollställning Eget Kapital$/, "Nollställning eget kapital") ?? "Nollställning eget kapital",
      rows,
      status,
      done: resets.map((v) => ({ ref: v.ref, text: v.text })),
      sources: earlier ? [src(earlier.y, earlier.v)] : [],
    });
  }

  // 2. Återföring av förra årets periodiseringar.
  const accrualAccounts = [...input.opening].filter(([a, v]) => isAccrualAccount(a) && v !== 0).map(([a]) => a).sort();
  for (const account of accrualAccounts) {
    const ib = input.opening.get(account)!;
    const reversals = active.filter((v) => v.date < input.end && (v.date === input.start || /återför/i.test(v.text)) && v.rows.some((r) => r.account === account));
    const reversed = reversals.reduce((s, v) => s + v.rows.filter((r) => r.account === account).reduce((t, r) => t + r.amount, 0), 0);
    const remaining = -ib - reversed;

    // Mönster 1: förra årets periodiseringar på bokslutsdagen. Summerar de till IB vänds de rad för rad.
    let rows: Row[] = [];
    let sources: OpeningSource[] = [];
    if (prevYear) {
      const made = activeVouchers(prevYear.vouchers).filter((v) => v.date === prevYear.end && v.rows.some((r) => r.account === account));
      const total = made.reduce((s, v) => s + v.rows.filter((r) => r.account === account).reduce((t, r) => t + r.amount, 0), 0);
      if (made.length && total === ib && reversed === 0) {
        rows = merge(made.flatMap((v) => v.rows.map((r) => ({ account: r.account, amount: -r.amount }))));
        sources = made.map((v) => src(prevYear, v));
      }
    }
    // Mönster 2: motkontot från den senaste periodiseringen eller återföringen på kontot, något tidigare år.
    if (!rows.length && remaining !== 0) {
      let found: { y: OpeningYear; v: ClosingVoucher; counter: string } | null = null;
      for (const y of [...input.history].reverse()) {
        const v = [...activeVouchers(y.vouchers)].reverse().find((x) => x.rows.length === 2 && x.rows.some((r) => r.account === account) && x.rows.some((r) => r.account !== account));
        if (v) {
          found = { y, v, counter: v.rows.find((r) => r.account !== account)!.account };
          break;
        }
      }
      rows = [
        { account, amount: remaining },
        { account: found?.counter ?? "", amount: -remaining },
      ];
      sources = found ? [src(found.y, found.v)] : [];
    }

    const status = remaining === 0 ? "done" : reversals.length ? "partial" : "todo";
    if (status === "done") rows = [];
    const counters = [...new Set(rows.filter((r) => r.account !== account).map((r) => r.account || "?"))].join(", ");
    // Texten som återföringar fick tidigare år, helst på samma konto.
    const atStart = input.history.flatMap((y) => activeVouchers(y.vouchers).filter((v) => v.date === y.start && !isEquityReset(v, y.start)));
    const earlier =
      atStart.filter((v) => v.rows.some((r) => r.account === account)).at(-1)?.text ??
      atStart.filter((v) => v.rows.some((r) => isAccrualAccount(r.account))).at(-1)?.text;
    steps.push({
      key: "accrual_reversal",
      title: `Återför periodisering på ${account}`,
      explanation:
        status === "partial"
          ? `En del av ingående saldo på ${account} är redan återfört. Resten vänds mot ${counters}.`
          : counters.includes("?")
            ? `Ingående saldo på ${account} ska vändas, men motkontot kunde inte hittas i tidigare år. Ange kontot.`
            : `Ingående saldo på ${account} vänds mot ${counters}, så att kostnaden eller intäkten hamnar på rätt år.`,
      date: input.start,
      text: earlier ?? "Återföring periodisering",
      rows,
      status,
      done: reversals.map((v) => ({ ref: v.ref, text: v.text })),
      sources,
    });
  }
  return steps;
}

export interface OpeningCheck {
  /** Konton där årets IB skiljer sig från föregående års UB. */
  diffs: Array<{ account: string; expected: Ore; actual: Ore }>;
  /**
   * Summan av föregående års UB på balanskonton. Skild från 0 när årets resultat inte är
   * bokfört mot eget kapital (8999/2099), dvs. bokslutet är inte klart.
   */
  previousImbalance: Ore;
}

/** Jämför årets ingående balanser med föregående års utgående. */
export function openingCheck(opening: Map<string, Ore>, previousClosing: Map<string, Ore>): OpeningCheck {
  const keep = (m: Map<string, Ore>) => new Map([...m].filter(([a, v]) => isBalanceAccount(a) && v !== 0));
  let imbalance = 0;
  for (const [a, v] of previousClosing) if (isBalanceAccount(a)) imbalance += v;
  return { diffs: diffBalances(keep(previousClosing), keep(opening)), previousImbalance: imbalance };
}
