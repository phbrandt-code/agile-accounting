import { formatSek, type Ore } from "./money";
import { isPaymentAccount } from "./suggest";
import { SOURCES, type EventTemplate, type Source } from "./templates";
import type { DraftRow } from "./voucher";

/**
 * Regelmotor: räknar fram konteringen för en händelsemall med kod, inte med AI.
 * Moms, beloppsgränser och avdragsrätt ska vara exakta och gå att följa, därför finns
 * gränserna här per år och varje regel som slår till ger en förklaring och en källa.
 */

/** Halvt prisbasbelopp per inkomstår (gräns för direktavdrag av inventarier). Källa: Skatteverket. */
export const HALF_PRICE_BASE: Record<number, Ore> = {
  2016: 2_215_000, 2017: 2_240_000, 2018: 2_275_000, 2019: 2_325_000, 2020: 2_365_000,
  2021: 2_380_000, 2022: 2_415_000, 2023: 2_625_000, 2024: 2_865_000, 2025: 2_940_000, 2026: 2_960_000,
};

export function halfPriceBase(date: string): Ore {
  const y = Number(date.slice(0, 4));
  const years = Object.keys(HALF_PRICE_BASE).map(Number).sort((a, b) => a - b);
  const use = years.filter((x) => x <= y).pop() ?? years[0]!;
  return HALF_PRICE_BASE[use]!;
}

/** Högsta belopp exkl. moms per person som momsen får dras av på vid måltidsrepresentation. */
export const REPRESENTATION_MEAL_LIMIT: Ore = 30_000;
/** Momssatsen på livsmedel sänktes från 12 % till 6 % den 1 april 2026 (påverkar schablonavdraget). */
const representationStandard = (date: string): Ore => (date >= "2026-04-01" ? 3_300 : 4_600);

export interface Facts {
  date: string;
  /** Att betala inklusive moms, i kronor (öre). */
  total: Ore;
  /** Moms enligt underlaget (öre), 0 eller null om ingen moms debiteras. */
  vat: Ore | null;
  /** Kontot betalningen syns på (1930, 2018, 2440 …). */
  paymentAccount: string;
  /** Antal personer vid representation. */
  persons?: number | null;
}

export interface Question {
  id: "persons";
  text: string;
}

export interface RuleResult {
  rows: DraftRow[];
  /** Förklaringar till regler som slog till, på svenska. */
  notes: string[];
  /** Sådant användaren måste kontrollera. */
  warnings: string[];
  /** Frågor som behöver svar för att förslaget ska bli rätt. */
  questions: Question[];
  sources: Source[];
}

const round = (x: number) => (x < 0 ? -Math.round(-x) : Math.round(x));

const REVERSE: Record<string, { base: string; out: string; in: string; box: string }> = {
  eu_service: { base: "4535", out: "2614", in: "2645", box: "21" },
  non_eu_service: { base: "4531", out: "2614", in: "2645", box: "22" },
  eu_goods: { base: "4515", out: "2614", in: "2645", box: "20" },
  domestic_reverse: { base: "4425", out: "2617", in: "2647", box: "24" },
};

/** Räknar fram verifikationsrader för en mall. Debet positivt, kredit negativt. */
export function applyTemplate(t: EventTemplate, f: Facts): RuleResult {
  const notes: string[] = t.note ? [t.note] : [];
  const warnings: string[] = [];
  const questions: Question[] = [];
  const sources: Source[] = [...t.sources];
  const addSource = (s: Source) => sources.some((x) => x.url === s.url) || sources.push(s);
  const total = Math.abs(f.total);
  const vat = Math.max(0, Math.abs(f.vat ?? 0));
  const rows: DraftRow[] = [];
  const pay = (account: string) => rows.push({ account, amount: -total });

  switch (t.vat) {
    case "private":
      rows.push({ account: t.account, amount: total });
      pay(f.paymentAccount);
      break;

    case "none":
      if (vat > 0) warnings.push(`Underlaget visar moms (${formatSek(vat)} kr) men mallen räknar med att ingen moms får dras av. Kontrollera.`);
      rows.push({ account: t.account, amount: total });
      pay(f.paymentAccount);
      break;

    case "eu_service":
    case "non_eu_service":
    case "eu_goods":
    case "domestic_reverse": {
      const r = REVERSE[t.vat]!;
      if (vat > 0) warnings.push(`Underlaget visar moms (${formatSek(vat)} kr). Vid omvänd skattskyldighet ska säljaren inte ta ut moms. Kontrollera säljarens land och VAT-nummer.`);
      const base = total - vat;
      const calc = round(base * 0.25);
      rows.push({ account: t.account, amount: base });
      if (vat > 0) rows.push({ account: "2640", amount: vat });
      rows.push({ account: r.base, amount: base }, { account: "4598", amount: -base });
      rows.push({ account: r.in, amount: calc }, { account: r.out, amount: -calc });
      pay(f.paymentAccount);
      notes.push(`Omvänd skattskyldighet: ${formatSek(base)} kr i ruta ${r.box}, utgående moms 25 % (${formatSek(calc)} kr) i ruta 30 och samma belopp som avdrag i ruta 48.`);
      notes.push("Momsen räknas med 25 %. Har tjänsten eller varan en annan svensk momssats, ändra beloppen.");
      addSource(SOURCES.momsdeklaration);
      break;
    }

    case "representation_meal": {
      const net = total - vat;
      let deductible = vat;
      if (net > REPRESENTATION_MEAL_LIMIT) {
        const persons = f.persons && f.persons > 0 ? Math.floor(f.persons) : null;
        if (!persons) {
          questions.push({ id: "persons", text: `Beloppet är över 300 kr exkl. moms. Hur många personer deltog?` });
          deductible = Math.min(vat, round((vat * REPRESENTATION_MEAL_LIMIT) / net));
          warnings.push("Förslaget räknar tills vidare med en person. Ange antal personer så räknas momsavdraget om.");
        } else if (net > REPRESENTATION_MEAL_LIMIT * persons) {
          deductible = Math.min(vat, round((vat * REPRESENTATION_MEAL_LIMIT * persons) / net));
          notes.push(`${formatSek(net)} kr exkl. moms för ${persons} personer är mer än 300 kr per person. Momsen dras av på ${formatSek(REPRESENTATION_MEAL_LIMIT * persons)} kr (${formatSek(deductible)} kr), resten blir kostnad.`);
          const std = representationStandard(f.date) * persons;
          if (std > deductible && vat >= std) notes.push(`Ingår alkohol får du i stället använda schablonen ${formatSek(representationStandard(f.date))} kr per person (${formatSek(std)} kr).`);
        } else {
          notes.push(`${formatSek(net)} kr exkl. moms för ${persons} personer ryms inom 300 kr per person. Hela momsen dras av.`);
        }
      }
      rows.push({ account: t.account, amount: total - deductible });
      if (deductible > 0) rows.push({ account: "2640", amount: deductible });
      pay(f.paymentAccount);
      break;
    }

    case "domestic": {
      let account = t.account;
      const net = total - vat;
      if (t.equipment) {
        const limit = halfPriceBase(f.date);
        if (net > limit) {
          account = t.equipment.asset;
          notes.push(`${formatSek(net)} kr exkl. moms är mer än ett halvt prisbasbelopp (${formatSek(limit)} kr för ${f.date.slice(0, 4)}). Det bokförs som inventarie på ${account} och skrivs av.`);
          warnings.push("Ingår inköpet i en större anskaffning (flera saker som hör ihop) gäller gränsen för hela anskaffningen.");
        } else {
          account = t.equipment.expense;
          notes.push(`${formatSek(net)} kr exkl. moms är högst ett halvt prisbasbelopp (${formatSek(limit)} kr för ${f.date.slice(0, 4)}), så det får dras av direkt.`);
        }
        addSource(SOURCES.inventarier);
      }
      rows.push({ account, amount: net });
      if (vat > 0) rows.push({ account: "2640", amount: vat });
      pay(f.paymentAccount);
      break;
    }
  }
  return { rows: rows.filter((r) => r.amount !== 0), notes, warnings, questions, sources };
}

/**
 * Betalkontot för ett förslag: leverantörsskuld för obetalda fakturor,
 * annars det betalkonto som oftast används i historiken (1930 om historik saknas).
 */
export function paymentAccountFor(payment: string, history: { rows: DraftRow[] }[]): string {
  if (payment === "obetald_faktura") return "2440";
  const count = new Map<string, number>();
  for (const v of history.slice(0, 100))
    for (const r of v.rows) if (r.amount < 0 && isPaymentAccount(r.account) && r.account !== "2440") count.set(r.account, (count.get(r.account) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "1930";
}

/**
 * Kontroller av ett förslag som inte kommer från en mall (till exempel ett förslag från historiken).
 * Ger varningar när förslaget ser ut att bryta mot en regel.
 */
export function checkRows(rows: DraftRow[], f: { date: string; total: Ore; vat: Ore | null; sellerCountry: string | null }): { warnings: string[]; sources: Source[] } {
  const warnings: string[] = [];
  const sources: Source[] = [];
  const has = (re: RegExp) => rows.some((r) => re.test(r.account));
  const foreign = !!f.sellerCountry && f.sellerCountry.toUpperCase() !== "SE";
  if (foreign && !(f.vat && f.vat > 0) && !has(/^26[1-3][4-7]$/) && !rows.every((r) => r.account === "2013" || isPaymentAccount(r.account))) {
    warnings.push(`Säljaren finns i ${f.sellerCountry} och tar inte ut moms, men förslaget saknar omvänd skattskyldighet (2614/2645). Kontrollera.`);
    sources.push(SOURCES.euTjanst, SOURCES.utanforEu);
  }
  // Försäljning (utgående moms 2610–2633) har momsen på en annan rad än ingående moms.
  const sale = has(/^26[1-3][0-3]$/) && !has(/^26[1-3][4-7]$/);
  if (!foreign && !sale && f.vat && f.vat > 0 && !has(/^264\d$/)) {
    warnings.push(`Underlaget har ${formatSek(f.vat)} kr i moms men förslaget drar inte av någon moms. Kontrollera.`);
  }
  const limit = halfPriceBase(f.date);
  const expense = rows.find((r) => r.account === "5410" && r.amount > limit);
  if (expense) {
    warnings.push(`${formatSek(expense.amount)} kr på förbrukningsinventarier är mer än ett halvt prisbasbelopp (${formatSek(limit)} kr). Det kan behöva bokföras som inventarie (1220 eller 1250).`);
    sources.push(SOURCES.inventarier);
  }
  return { warnings, sources };
}
