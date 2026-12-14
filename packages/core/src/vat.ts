import type { Ore } from "./money";
import type { DraftRow } from "./voucher";

/**
 * Momsrapport (momsdeklaration, SKV 4700) från bokföringen.
 * Rutorna räknas fram från saldon på BAS-konton under perioden.
 * Belopp i deklarationen anges i hela kronor; ören stryks i varje ruta, och ruta 49 räknas från de strukna beloppen.
 */

export const VAT_BOXES = [
  "05", "06", "07", "08", "10", "11", "12", "20", "21", "22", "23", "24", "30", "31", "32",
  "35", "36", "37", "38", "39", "40", "41", "42", "50", "60", "61", "62", "48", "49",
] as const;
export type VatBox = (typeof VAT_BOXES)[number];

export const VAT_BOX_NAMES: Record<VatBox, string> = {
  "05": "Momspliktig försäljning som inte ingår i ruta 06, 07 eller 08",
  "06": "Momspliktiga uttag",
  "07": "Beskattningsunderlag vid vinstmarginalbeskattning",
  "08": "Hyresinkomster vid frivillig skattskyldighet",
  "10": "Utgående moms 25 %",
  "11": "Utgående moms 12 %",
  "12": "Utgående moms 6 %",
  "20": "Inköp av varor från ett annat EU-land",
  "21": "Inköp av tjänster från ett annat EU-land enligt huvudregeln",
  "22": "Inköp av tjänster från ett land utanför EU",
  "23": "Inköp av varor i Sverige som köparen är skattskyldig för",
  "24": "Övriga inköp av tjänster i Sverige som köparen är skattskyldig för",
  "30": "Utgående moms 25 % på inköp i ruta 20–24",
  "31": "Utgående moms 12 % på inköp i ruta 20–24",
  "32": "Utgående moms 6 % på inköp i ruta 20–24",
  "35": "Försäljning av varor till ett annat EU-land",
  "36": "Försäljning av varor utanför EU",
  "37": "Mellanmans inköp av varor vid trepartshandel",
  "38": "Mellanmans försäljning av varor vid trepartshandel",
  "39": "Försäljning av tjänster till näringsidkare i annat EU-land enligt huvudregeln",
  "40": "Övrig försäljning av tjänster omsatta utom landet",
  "41": "Försäljning när köparen är skattskyldig i Sverige",
  "42": "Övrig försäljning m.m.",
  "50": "Beskattningsunderlag vid import",
  "60": "Utgående moms 25 % vid import",
  "61": "Utgående moms 12 % vid import",
  "62": "Utgående moms 6 % vid import",
  "48": "Ingående moms att dra av",
  "49": "Moms att betala eller få tillbaka",
};

/** Elementnamn i Skatteverkets fil för momsdeklaration (eSKDUpload 6.0), i den ordning de ska stå. */
export const VAT_XML: Record<VatBox, string> = {
  "05": "ForsMomsEjAnnan", "06": "UttagMoms", "07": "UlagMargbesk", "08": "HyrinkomstFriv",
  "10": "MomsUtgHog", "11": "MomsUtgMedel", "12": "MomsUtgLag",
  "20": "InkopVaruAnnatEg", "21": "InkopTjanstAnnatEg", "22": "InkopTjanstUtomEg", "23": "InkopVaruSverige", "24": "InkopTjanstSverige",
  "30": "MomsInkopUtgHog", "31": "MomsInkopUtgMedel", "32": "MomsInkopUtgLag",
  "35": "ForsVaruAnnatEg", "36": "ForsVaruUtomEg", "37": "InkopVaruMellan3p", "38": "ForsVaruMellan3p",
  "39": "ForsTjSkskAnnatEg", "40": "ForsTjOvrUtomEg", "41": "ForsKopareSkskSverige", "42": "ForsOvrigt",
  "50": "MomsUlagImport", "60": "MomsImportUtgHog", "61": "MomsImportUtgMedel", "62": "MomsImportUtgLag",
  "48": "MomsIngAvdr", "49": "MomsBetala",
};

const OUTPUT_VAT_BOXES: VatBox[] = ["10", "11", "12", "30", "31", "32", "60", "61", "62"];

/** Momskonton som förs över vid momsredovisningen (alla 26xx utom redovisningskontot och vilande moms). */
export const isVatAccount = (a: string) => /^26[1-4]\d$/.test(a) && a !== "2618" && a !== "2628" && a !== "2638" && a !== "2648";

/**
 * Vilken ruta ett konto hör till enligt BAS. Intäkter och utgående moms (kredit) räknas med omvänt tecken.
 * null = kontot påverkar inte deklarationen.
 */
export function vatBoxFor(account: string): VatBox | null {
  const n = Number(account);
  if (!/^\d{4}$/.test(account)) return null;
  // Utgående moms
  if (account.startsWith("261")) return ({ "4": "30", "7": "30", "5": "60", "8": null } as Record<string, VatBox | null>)[account[3]!] ?? "10";
  if (account.startsWith("262")) return ({ "4": "31", "7": "31", "5": "61", "8": null } as Record<string, VatBox | null>)[account[3]!] ?? "11";
  if (account.startsWith("263")) return ({ "4": "32", "7": "32", "5": "62", "8": null } as Record<string, VatBox | null>)[account[3]!] ?? "12";
  if (account.startsWith("264")) return account === "2648" ? null : "48";
  // Försäljning
  if (n >= 3000 && n <= 3099) return ["3004", "3044"].includes(account) ? "42" : "05";
  if (n >= 3100 && n <= 3199) return account === "3105" ? "36" : account === "3108" ? "35" : "05";
  if (n >= 3200 && n <= 3299) return account === "3231" ? "41" : "05";
  if (n >= 3300 && n <= 3399) return account === "3308" ? "39" : "40";
  if (n >= 3400 && n <= 3499) return account === "3404" ? "42" : "06";
  if (n >= 3500 && n <= 3739) return "05";
  // Inköp med omvänd skattskyldighet och import
  if (n >= 4415 && n <= 4417) return "23";
  if (n >= 4425 && n <= 4427) return "24";
  if (n >= 4515 && n <= 4517) return "20";
  if (n >= 4531 && n <= 4533) return "22";
  if (n >= 4535 && n <= 4537) return "21";
  if (n >= 4545 && n <= 4547) return "50";
  return null;
}

/** Rutor där kreditsaldo ger positivt belopp. */
const creditBox = (b: VatBox) => ["05", "06", "07", "08", "35", "36", "38", "39", "40", "41", "42", ...OUTPUT_VAT_BOXES].includes(b);

/**
 * En verifikation som för över momsen till redovisningskontot (momsredovisning): bara momskonton,
 * 2650/1650 och öresutjämning. Den ska inte räknas med när perioden momsen tas fram.
 */
export function isVatSettlement(rows: { account: string; amount: Ore }[]): boolean {
  const vat = rows.filter((r) => isVatAccount(r.account)).length;
  return vat >= 1 && rows.some((r) => r.account === "2650" || r.account === "1650") && rows.every((r) => isVatAccount(r.account) || ["2650", "1650", "3740"].includes(r.account));
}

export interface VatReport {
  /** Belopp i hela kronor per ruta, som de ska stå i deklarationen. */
  boxes: Record<VatBox, number>;
  /** Exakta belopp i öre per ruta. */
  exact: Record<VatBox, Ore>;
  /** Saldo per konto som ingår, i öre (debet +). */
  accounts: { account: string; box: VatBox; amount: Ore }[];
  /** Momskontonas saldon som förs över vid momsredovisningen. */
  vatBalances: Map<string, Ore>;
}

/** Tar fram momsrapporten från periodens rader (momsredovisningar ska redan vara bortfiltrerade). */
export function vatReport(rows: { account: string; amount: Ore }[]): VatReport {
  const byAccount = new Map<string, Ore>();
  for (const r of rows) byAccount.set(r.account, (byAccount.get(r.account) ?? 0) + r.amount);
  const exact = Object.fromEntries(VAT_BOXES.map((b) => [b, 0])) as Record<VatBox, Ore>;
  const accounts: VatReport["accounts"] = [];
  for (const [account, amount] of [...byAccount].sort(([a], [b]) => a.localeCompare(b))) {
    const box = vatBoxFor(account);
    if (!box || amount === 0) continue;
    exact[box] += creditBox(box) ? -amount : amount;
    accounts.push({ account, box, amount });
  }
  const boxes = Object.fromEntries(VAT_BOXES.map((b) => [b, Math.trunc(exact[b] / 100)])) as Record<VatBox, number>;
  boxes["49"] = OUTPUT_VAT_BOXES.reduce((s, b) => s + boxes[b], 0) - boxes["48"];
  exact["49"] = OUTPUT_VAT_BOXES.reduce((s, b) => s + exact[b], 0) - exact["48"];
  const vatBalances = new Map([...byAccount].filter(([a, v]) => isVatAccount(a) && v !== 0).sort(([a], [b]) => a.localeCompare(b)));
  return { boxes, exact, accounts, vatBalances };
}

/**
 * Rader för momsredovisningen: momskontona nollställs, moms att betala krediteras 2650
 * (moms att få tillbaka debiteras refundAccount, normalt 1650 eller 2650) och öresskillnaden går till 3740.
 */
export function vatSettlementRows(report: VatReport, refundAccount = "2650"): DraftRow[] {
  const rows: DraftRow[] = [...report.vatBalances].map(([account, amount]) => ({ account, amount: -amount }));
  const tax = report.boxes["49"] * 100;
  if (tax > 0) rows.push({ account: "2650", amount: -tax });
  if (tax < 0) rows.push({ account: refundAccount, amount: -tax });
  const rest = rows.reduce((s, r) => s + r.amount, 0);
  if (rest !== 0) rows.push({ account: "3740", amount: -rest });
  return rows;
}

const MONTHS = ["januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december"];

/** "januari 2024 - december 2024" */
export function vatPeriodText(from: string, to: string): string {
  const m = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
  return `${m(from)} - ${m(to)}`;
}

/**
 * Fil för uppladdning i Skatteverkets e-tjänst Momsdeklaration (eSKDUpload version 6.0).
 * orgNr: 10 siffror (personnummer för enskild firma). period: sista månaden i perioden, YYYYMM.
 */
export function vatXml(orgNr: string, period: string, boxes: Record<VatBox, number>): string {
  const digits = orgNr.replace(/\D/g, "").slice(-10);
  if (digits.length !== 10) throw new Error("Organisationsnumret ska ha 10 siffror");
  if (!/^\d{6}$/.test(period)) throw new Error("Perioden ska anges som ÅÅÅÅMM");
  const lines = VAT_BOXES.filter((b) => b === "49" || boxes[b] !== 0).map((b) => `<${VAT_XML[b]}>${boxes[b]}</${VAT_XML[b]}>`);
  return [
    '<?xml version="1.0" encoding="ISO-8859-1"?>',
    '<eSKDUpload Version="6.0">',
    `<OrgNr>${digits.slice(0, 6)}-${digits.slice(6)}</OrgNr>`,
    "<Moms>",
    `<Period>${period}</Period>`,
    ...lines,
    "</Moms>",
    "</eSKDUpload>",
    "",
  ].join("\r\n");
}
