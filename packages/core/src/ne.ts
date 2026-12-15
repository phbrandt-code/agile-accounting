import { isBalanceAccount } from "./ledger";
import type { Ore } from "./money";

/**
 * NE-bilagan (SKV 2161) för enskild näringsverksamhet med förenklat årsbokslut.
 *
 * Fältkoderna (SRU) kommer från Skatteverkets fältförteckning för NE
 * (2025P4, samma koder 2026P4). Kontoindelningen på sida 1 följer BAS
 * kopplingstabell för NE (K1). Beloppen anges i hela kronor.
 */

export type NeField =
  | "B1" | "B2" | "B3" | "B4" | "B5" | "B6" | "B7" | "B8" | "B9"
  | "B10" | "B11" | "B12" | "B13" | "B14" | "B15" | "B16"
  | "R1" | "R2" | "R3" | "R4" | "R5" | "R6" | "R7" | "R8" | "R9" | "R10" | "R11"
  | "R12" | "R13" | "R14" | "R15" | "R16" | "R24" | "R29"
  | "R30" | "R31" | "R32" | "R33" | "R34" | "R35" | "R36" | "R37" | "R38" | "R39"
  | "R40" | "R41" | "R42" | "R43" | "R47" | "R48";

/** SRU-kod per ruta. Summeringsrutor utan kod (R29, R33, R35, R42) lämnas inte i filen. */
export const NE_SRU: Partial<Record<NeField, string>> = {
  B1: "7200", B2: "7210", B3: "7211", B4: "7212", B5: "7213", B6: "7240", B7: "7250", B8: "7260", B9: "7280",
  B10: "7300", B11: "7320", B12: "7330", B13: "7380", B14: "7381", B15: "7382", B16: "7383",
  R1: "7400", R2: "7401", R3: "7402", R4: "7403", R5: "7500", R6: "7501", R7: "7502", R8: "7503", R9: "7504", R10: "7505", R11: "7440",
  R12: "7600", R13: "7601", R14: "7700", R15: "7602", R16: "7701", R24: "7705",
  R30: "7708", R31: "7607", R32: "7608", R34: "7709", R36: "7710", R37: "7609", R38: "7711", R39: "7712",
  R40: "7610", R41: "7713", R43: "7714", R47: "7630", R48: "7730",
};

/** Räkenskapsårets början och slut (ÅÅÅÅMMDD). */
export const NE_SRU_START = "7011";
export const NE_SRU_END = "7012";

export const NE_NAMES: Record<NeField, string> = {
  B1: "Immateriella anläggningstillgångar",
  B2: "Byggnader och markanläggningar",
  B3: "Mark och andra tillgångar som inte får skrivas av",
  B4: "Maskiner och inventarier",
  B5: "Övriga anläggningstillgångar",
  B6: "Varulager",
  B7: "Kundfordringar",
  B8: "Övriga fordringar",
  B9: "Kassa och bank",
  B10: "Eget kapital",
  B11: "Obeskattade reserver",
  B12: "Avsättningar",
  B13: "Låneskulder",
  B14: "Skatteskulder",
  B15: "Leverantörsskulder",
  B16: "Övriga skulder",
  R1: "Försäljning och utfört arbete samt övriga momspliktiga intäkter",
  R2: "Momsfria intäkter",
  R3: "Bil- och bostadsförmån m.m.",
  R4: "Ränteintäkter, utdelningar m.m.",
  R5: "Varor, material och tjänster",
  R6: "Övriga externa kostnader",
  R7: "Anställd personal",
  R8: "Räntekostnader m.m.",
  R9: "Av- och nedskrivningar av byggnader och markanläggningar",
  R10: "Av- och nedskrivningar av maskiner och inventarier och immateriella tillgångar",
  R11: "Bokfört resultat",
  R12: "Bokfört resultat (från R11)",
  R13: "Bokförda kostnader som inte ska dras av",
  R14: "Bokförda intäkter som inte ska tas upp",
  R15: "Intäkter som inte bokförts men som ska tas upp",
  R16: "Kostnader som inte bokförts men som ska dras av",
  R24: "Outnyttjat underskott från föregående år (R48 förra året)",
  R29: "Sammanlagt resultat",
  R30: "Positiv räntefördelning",
  R31: "Negativ räntefördelning",
  R32: "Återföring av periodiseringsfond",
  R33: "Resultat efter räntefördelning och återföring",
  R34: "Avsättning till periodiseringsfond (högst 30 % av R33)",
  R35: "Resultat efter periodiseringsfond",
  R36: "Ökning av expansionsfond",
  R37: "Minskning av expansionsfond",
  R38: "Egna pensionspremier",
  R39: "Särskild löneskatt på pensionspremier i R38",
  R40: "Medgivna avdrag för egenavgifter föregående år (R43 förra året)",
  R41: "Påförda egenavgifter enligt slutskattebesked",
  R42: "Underlag för egenavgifter",
  R43: "Årets beräknade avdrag för egenavgifter (schablon)",
  R47: "Överskott (till INK1 punkt 10.1)",
  R48: "Underskott (till INK1 punkt 10.2, och till R24 nästa år)",
};

export const NE_BALANCE: NeField[] = ["B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11", "B12", "B13", "B14", "B15", "B16"];
export const NE_RESULT: NeField[] = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11"];
/** Skattemässiga justeringar som användaren fyller i (alla ≥ 0). R43 räknas fram men får ändras. */
export const NE_INPUTS = ["R13", "R14", "R15", "R16", "R24", "R30", "R31", "R32", "R34", "R36", "R37", "R38", "R39", "R40", "R41", "R43"] as const;
export type NeInput = (typeof NE_INPUTS)[number];
export type NeInputs = Partial<Record<NeInput, number>>;

const n = (a: string) => Number(a);
const inRange = (a: string, from: number, to: number) => n(a) >= from && n(a) <= to;

/** Vilken ruta på sida 1 ett konto hör till, utifrån kontonummer (och namn för momsfria intäkter). */
export function neFieldFor(account: string, amount: Ore, name = ""): NeField | null {
  const a = n(account);
  if (isBalanceAccount(account)) {
    if (a >= 2000 && a <= 2099) return "B10";
    if (a < 2000) {
      // Tillgång med kreditsaldo (t.ex. övertrasserat konto) redovisas som skuld.
      if (amount < 0) return "B16";
      if (a < 1100) return "B1";
      if (inRange(account, 1100, 1129) || inRange(account, 1150, 1179) || inRange(account, 1190, 1199)) return "B2";
      if (inRange(account, 1130, 1149) || inRange(account, 1180, 1189) || a === 1291) return "B3";
      if (a < 1300) return "B4";
      if (a < 1400) return "B5";
      if (a < 1500) return "B6";
      if (a < 1600) return "B7";
      if (a < 1900) return "B8";
      return "B9";
    }
    // Skuld med debetsaldo (t.ex. moms att få tillbaka på 2650) redovisas som fordran.
    if (amount > 0) return "B8";
    if (a < 2200) return "B11";
    if (a < 2300) return "B12";
    if (a < 2400 || inRange(account, 2410, 2419) || inRange(account, 2480, 2489)) return "B13";
    if (inRange(account, 2440, 2449) || inRange(account, 2460, 2479)) return "B15";
    return "B16";
  }
  if (a >= 3000 && a <= 3999) {
    if (/momsfri/i.test(name) || inRange(account, 3100, 3199) || inRange(account, 3300, 3399)) return "R2";
    if (a >= 3800 && a <= 3899) return "R4";
    return "R1";
  }
  if (a < 5000) return "R5";
  if (a < 7000) return "R6";
  if (a < 7700) return "R7";
  if ([772, 777, 782, 784].includes(Math.floor(a / 10))) return "R9";
  if (a < 7900) return "R10";
  if (a < 8000) return "R8";
  if (a < 8400) return "R4";
  if (a < 8500) return "R8";
  if (inRange(account, 8850, 8859)) return "R10";
  return null; // 85xx–89xx: bokslutsdispositioner, skatt och årets resultat
}

export interface NeAccountLine { account: string; name: string; amount: Ore; field: NeField | null }

export interface NeResult {
  fields: Record<NeField, number>;
  /** Kontona bakom varje ruta på sida 1, i öre. */
  accounts: NeAccountLine[];
  warnings: string[];
}

const kr = (ore: Ore) => {
  const v = Math.round(Math.abs(ore) / 100) * Math.sign(ore);
  return v === 0 ? 0 : v;
};

/**
 * Räknar fram NE-bilagan.
 * closing: utgående saldon på balanskonton. movements: årets rörelser per konto (resultatkonton används).
 */
export function neReport(closing: Map<string, Ore>, movements: Map<string, Ore>, names: Map<string, string>, inputs: NeInputs = {}, rate = 0.25): NeResult {
  const ore = new Map<NeField, Ore>();
  const add = (f: NeField, v: Ore) => ore.set(f, (ore.get(f) ?? 0) + v);
  const accounts: NeAccountLine[] = [];
  const warnings: string[] = [];

  for (const [account, amount] of [...closing].sort()) {
    if (amount === 0 || !isBalanceAccount(account)) continue;
    const field = neFieldFor(account, amount, names.get(account));
    accounts.push({ account, name: names.get(account) ?? "", amount, field });
    if (field && field !== "B10") add(field, NE_BALANCE.indexOf(field) < 9 ? amount : -amount);
  }
  for (const [account, amount] of [...movements].sort()) {
    if (amount === 0 || isBalanceAccount(account) || account === "8999") continue;
    const field = neFieldFor(account, amount, names.get(account));
    accounts.push({ account, name: names.get(account) ?? "", amount, field });
    if (!field) {
      warnings.push(`Konto ${account} ${names.get(account) ?? ""} kan inte föras till någon ruta på NE-bilagan.`);
      continue;
    }
    // Intäkter (R1–R4) som positiva tal, kostnader (R5–R10) som positiva tal.
    add(field, ["R1", "R2", "R3", "R4"].includes(field) ? -amount : amount);
  }

  const f = {} as Record<NeField, number>;
  for (const k of [...NE_BALANCE, ...NE_RESULT]) f[k] = kr(ore.get(k) ?? 0);
  f.R11 = f.R1 + f.R2 + f.R3 + f.R4 - f.R5 - f.R6 - f.R7 - f.R8 - f.R9 - f.R10;
  // Eget kapital är det som balanserar (inklusive årets resultat, även om det inte är bokat ännu).
  f.B10 = f.B1 + f.B2 + f.B3 + f.B4 + f.B5 + f.B6 + f.B7 + f.B8 + f.B9 - (f.B11 + f.B12 + f.B13 + f.B14 + f.B15 + f.B16);

  // Kontroll mot bokfört eget kapital: −(20xx) + ej bokfört resultat.
  let equity = 0;
  for (const [a, v] of closing) if (a >= "2000" && a <= "2099") equity -= v;
  let unbooked = 0;
  for (const [a, v] of movements) if (!isBalanceAccount(a)) unbooked -= v; // inklusive 8999: det som inte förts till 20xx
  const diff = Math.abs(kr(equity + unbooked) - f.B10);
  if (diff > 2) warnings.push(`Eget kapital enligt bokföringen (${kr(equity + unbooked)} kr) skiljer sig från tillgångar minus skulder (${f.B10} kr). Kontrollera balansräkningen.`);

  for (const k of NE_INPUTS) {
    const v = inputs[k];
    if (v !== undefined && (!Number.isInteger(v) || v < 0)) warnings.push(`${k} ska vara ett heltal i kronor, 0 eller mer.`);
  }
  const i = (k: NeInput) => Math.max(0, Math.round(inputs[k] ?? 0));
  f.R12 = f.R11;
  for (const k of NE_INPUTS) f[k] = i(k);
  f.R29 = f.R12 + f.R13 - f.R14 + f.R15 - f.R16 - f.R24;
  f.R33 = f.R29 - f.R30 + f.R31 + f.R32;
  if (f.R34 > Math.max(0, Math.floor(f.R33 * 0.3))) warnings.push("Avsättningen till periodiseringsfond (R34) får vara högst 30 % av R33.");
  f.R35 = f.R33 - f.R34;
  f.R42 = f.R35 - f.R36 + f.R37 - f.R38 - f.R39 + f.R40 - f.R41;
  f.R43 = inputs.R43 !== undefined ? i("R43") : neSchablon(f.R42, rate);
  const result = f.R42 - f.R43;
  f.R47 = Math.max(0, result);
  f.R48 = Math.max(0, -result);
  return { fields: f, accounts, warnings };
}

/** Schablonavdrag för egenavgifter: 25 % av underlaget (lägre sats för den som är född 1958 eller tidigare). */
export function neSchablon(r42: number, rate = 0.25): number {
  return r42 > 0 ? Math.round(r42 * rate) : 0;
}

/** Fältkod och värde för NE-blanketten i SRU-filen. Nollor lämnas bort. */
export function neSruFields(fields: Record<NeField, number>, start: string, end: string): Array<[string, string]> {
  const out: Array<[string, string]> = [
    [NE_SRU_START, start.replaceAll("-", "")],
    [NE_SRU_END, end.replaceAll("-", "")],
  ];
  for (const [field, code] of Object.entries(NE_SRU) as Array<[NeField, string]>) {
    const v = fields[field];
    if (v) out.push([code, String(v)]);
  }
  return out;
}

/** Belopp från en NE-bilaga som faktiskt lämnats in, sparade som data per beskattningsår. */
export interface FiledNe { taxYear: number; R48: number | null; R43: number | null }
/** Var förvalet kommer ifrån: inlämnad NE, appens NE för förra året, eller inget (första året). */
export type NeCarrySource = "filed" | "app" | "none";
export interface NeCarry { defaults: NeInputs; source: { R24: NeCarrySource; R40: NeCarrySource } }

/** Beskattningsåret är året då räkenskapsåret slutar. */
export const neTaxYear = (end: string) => Number(end.slice(0, 4));

/** Beskattningsåret för räkenskapsåret före det som börjar `start` (dagen före slutar förra året). */
export function nePrevTaxYear(start: string): number {
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.getUTCFullYear();
}

/**
 * Förval för R24 och R40. Det som står i förra årets inlämnade NE går före appens
 * egen beräkning, så att ett fel tidigare i kedjan inte följer med år efter år.
 */
export function neCarryForward(prev: NeResult | null, filed: FiledNe | null | undefined): NeCarry {
  const pick = (f: number | null | undefined, app: number | undefined): [number, NeCarrySource] =>
    f !== null && f !== undefined ? [f, "filed"] : app !== undefined ? [app, "app"] : [0, "none"];
  const [R24, s24] = pick(filed?.R48, prev?.fields.R48);
  const [R40, s40] = pick(filed?.R43, prev?.fields.R43);
  return { defaults: { R24, R40 }, source: { R24: s24, R40: s40 } };
}
