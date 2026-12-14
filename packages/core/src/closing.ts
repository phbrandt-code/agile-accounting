import { isBalanceAccount, type Row } from "./ledger";
import type { Ore } from "./money";

/**
 * Årsbokslut för enskild firma: förslag på bokslutsverifikationer utifrån hur
 * tidigare år har stängts (periodiseringar, årets resultat, nollställning av
 * eget kapital).
 */

export interface ClosingVoucher {
  id: string;
  ref: string;
  date: string;
  text: string;
  corrects?: string | null;
  rows: Row[];
}

/** Rättelser enligt BFNAR 2013:2 görs med "Annullering av Vx". Både annulleringen och originalet räknas bort. */
export function activeVouchers<T extends ClosingVoucher>(vouchers: T[]): T[] {
  const annulled = new Set<string>();
  for (const v of vouchers) {
    if (v.corrects) annulled.add(v.corrects);
    const m = /^Annullering (?:av )?([A-ZÅÄÖ]{1,3}\d+)/.exec(v.text);
    if (m) {
      const orig = vouchers.find((x) => x.ref === m[1]);
      if (orig) annulled.add(orig.id);
    }
  }
  return vouchers.filter((v) => !annulled.has(v.id) && !v.corrects && !v.text.startsWith("Annullering"));
}

/** Konton för periodiseringar: förutbetalda kostnader/upplupna intäkter (17xx) och upplupna kostnader/förutbetalda intäkter (29xx). */
export const isAccrualAccount = (a: string) => a.startsWith("17") || a.startsWith("29");
/** Eget kapital i enskild firma som förs över till 2010 vid årets början (uttag, insättningar, årets resultat m.m.). */
export const isEquitySubAccount = (a: string) => /^20[1-9]\d$/.test(a) && a !== "2010";

export interface ClosingStep {
  key: "equity_reset" | "accrual_reversal" | "accrual" | "result";
  title: string;
  explanation: string;
  date: string;
  text: string;
  rows: Row[];
  /** Beloppet får ändras av användaren (periodisering är en bedömning). */
  editable: boolean;
  done: { ref: string; text: string } | null;
}

export interface ClosingInput {
  start: string;
  end: string;
  /** Ingående balanser för året. */
  opening: Map<string, Ore>;
  /** Årets verifikationer. */
  vouchers: ClosingVoucher[];
  /** Föregående års verifikationer, för att hitta mönster. Tom om året saknas. */
  previous: ClosingVoucher[];
}

const sum = (rows: Row[]) => rows.reduce((s, r) => s + r.amount, 0);
const nonZero = (rows: Row[]) => rows.filter((r) => r.amount !== 0);

/** Söker en verifikation bland de aktiva som har exakt dessa rader (ordningen spelar ingen roll). */
function findMatching(vouchers: ClosingVoucher[], rows: Row[], date?: string) {
  const key = (rs: Row[]) =>
    [...nonZero(rs)]
      .map((r) => `${r.account}:${r.amount}`)
      .sort()
      .join(",");
  const want = key(rows);
  return vouchers.find((v) => (!date || v.date === date) && key(v.rows) === want) ?? null;
}

/** Bokslutsstegen för ett år, i den ordning de görs. Stegen som redan är bokförda får done satt. */
export function closingSteps(input: ClosingInput): ClosingStep[] {
  const active = activeVouchers(input.vouchers);
  const prevActive = activeVouchers(input.previous);
  const steps: ClosingStep[] = [];

  // 1. Nollställning av eget kapital vid årets början: 2011–2099 förs till 2010.
  const eqRows = nonZero([...input.opening].filter(([a]) => isEquitySubAccount(a)).map(([account, v]) => ({ account, amount: -v })));
  if (eqRows.length) {
    const rows = [...eqRows, { account: "2010", amount: -sum(eqRows) }].filter((r) => r.amount !== 0);
    const done =
      findMatching(active, rows) ??
      // Gjord på annat sätt: en verifikation som för underkontona mot 2010 (beloppen kan avvika på öret).
      active.find((v) => v.rows.some((r) => r.account === "2010") && (/nollst/i.test(v.text) || eqRows.every((e) => v.rows.some((r) => r.account === e.account)))) ??
      null;
    steps.push({
      key: "equity_reset",
      title: "Nollställ eget kapital",
      explanation: "Förra årets uttag, insättningar och resultat (2011–2099) förs över till eget kapital 2010.",
      date: input.start,
      text: "Nollställning eget kapital",
      rows,
      editable: false,
      done: done && { ref: done.ref, text: done.text },
    });
  }

  // 2. Återför förra årets periodiseringar (ingående saldo på 17xx/29xx).
  const accrualIb = [...input.opening].filter(([a, v]) => isAccrualAccount(a) && v !== 0);
  for (const [account, ib] of accrualIb) {
    // Motkontot hämtas från periodiseringen förra året, annars från en tidigare återföring.
    const source = [...prevActive].reverse().find((v) => v.rows.some((r) => r.account === account) && v.rows.length === 2);
    const counter = source?.rows.find((r) => r.account !== account)?.account;
    if (!counter) continue;
    const rows = [
      { account, amount: -ib },
      { account: counter, amount: ib },
    ];
    const done = active.find((v) => v.rows.some((r) => r.account === account && r.amount === -ib)) ?? null;
    steps.push({
      key: "accrual_reversal",
      title: `Återför förra årets periodisering på ${account}`,
      explanation: `Ingående saldo på ${account} vänds mot ${counter}, så att kostnaden eller intäkten hamnar på rätt år.`,
      date: input.start,
      text: "Periodisering",
      rows,
      editable: false,
      done: done && { ref: done.ref, text: done.text },
    });
  }

  // 3. Årets periodiseringar på bokslutsdagen, med förra årets som mall.
  const prevEnd = input.previous.length ? input.previous.reduce((m, v) => (v.date > m ? v.date : m), "") : "";
  const templates = prevActive.filter((v) => v.date === prevEnd && v.rows.length === 2 && v.rows.some((r) => isAccrualAccount(r.account)));
  for (const t of templates) {
    const acc = t.rows.find((r) => isAccrualAccount(r.account))!;
    const other = t.rows.find((r) => r !== acc)!;
    const done = active.find((v) => v.date === input.end && v.rows.length === 2 && v.rows.some((r) => r.account === acc.account) && v.rows.some((r) => r.account === other.account)) ?? null;
    steps.push({
      key: "accrual",
      title: `Periodisering ${acc.account}/${other.account}`,
      explanation: `Förra året bokades ${t.ref} "${t.text}" på bokslutsdagen. Ange årets belopp, eller hoppa över steget om det inte behövs.`,
      date: input.end,
      text: t.text,
      rows: done ? done.rows : t.rows.map((r) => ({ account: r.account, amount: r.amount })),
      editable: !done,
      done: done && { ref: done.ref, text: done.text },
    });
  }

  // 4. Årets resultat: resultatkontona summeras mot 8999 och förs till 2099.
  const movements = new Map<string, Ore>();
  for (const v of input.vouchers) for (const r of v.rows) movements.set(r.account, (movements.get(r.account) ?? 0) + r.amount);
  let s = 0;
  for (const [a, v] of movements) if (!isBalanceAccount(a) && a !== "8999") s += v;
  const booked = movements.get("8999") ?? 0;
  const remaining = -s - booked;
  const lastResult = [...active].reverse().find((v) => v.rows.some((r) => r.account === "8999"));
  steps.push({
    key: "result",
    title: "Årets resultat",
    explanation:
      s === 0
        ? "Det finns inget resultat att boka."
        : `Resultatet ${s < 0 ? "(vinst)" : "(förlust)"} bokas mot 8999 och förs till eget kapital 2099. Görs sist, när alla andra bokslutsposter är bokförda.`,
    date: input.end,
    text: "Årets resultat",
    rows: remaining === 0 ? lastResult?.rows ?? [] : [
      { account: "2099", amount: -remaining },
      { account: "8999", amount: remaining },
    ],
    editable: false,
    done: remaining === 0 && lastResult ? { ref: lastResult.ref, text: lastResult.text } : remaining === 0 ? { ref: "", text: "Inget resultat" } : null,
  });
  return steps;
}
