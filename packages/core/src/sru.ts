/**
 * SRU-filer för Skatteverkets e-tjänst Filöverföring: INFO.SRU (vem som lämnar)
 * och BLANKETTER.SRU (blanketterna). Teckenkodning ISO 8859-1, radslut LF.
 */

/** Person- eller organisationsnummer med tolv siffror (sekel först), som SRU-filen kräver. */
export function sruId(nr: string, today = new Date()): string {
  const d = nr.replace(/\D/g, "");
  if (d.length === 12) return d;
  if (d.length !== 10) throw new Error(`Ogiltigt person- eller organisationsnummer: ${nr}`);
  // Organisationsnummer har månadssiffror ≥ 20 och får sekel 16.
  if (Number(d.slice(2, 4)) >= 20) return "16" + d;
  const yy = Number(d.slice(0, 2));
  const plus = nr.includes("+");
  let century = yy > today.getFullYear() % 100 ? 19 : 20;
  if (plus) century -= 1;
  return String(century) + d;
}

const stamp = (d: Date) => {
  const p = (x: number) => String(x).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())} ${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

/** Text i SRU-filen får inte innehålla radbrytningar. */
const clean = (s: string) => s.replace(/[\r\n]+/g, " ").trim();

export interface SruSender {
  id: string;
  name: string;
  address?: string;
  postalCode: string;
  city: string;
}

export function sruInfo(sender: SruSender, created = new Date(), program = "AgileAccounting"): string {
  const lines = [
    "#DATABESKRIVNING_START",
    "#PRODUKT SRU",
    `#SKAPAD ${stamp(created)}`,
    `#PROGRAM ${clean(program)}`,
    "#FILNAMN BLANKETTER.SRU",
    "#DATABESKRIVNING_SLUT",
    "#MEDIELEV_START",
    `#ORGNR ${sruId(sender.id, created)}`,
    `#NAMN ${clean(sender.name)}`,
    ...(sender.address?.trim() ? [`#ADRESS ${clean(sender.address)}`] : []),
    `#POSTNR ${sender.postalCode.replace(/\s/g, "")}`,
    `#POSTORT ${clean(sender.city)}`,
    "#MEDIELEV_SLUT",
  ];
  return lines.join("\n") + "\n";
}

export interface SruForm {
  /** T.ex. "NE-2025P4". */
  form: string;
  id: string;
  name?: string;
  fields: Array<[string, string]>;
}

export function sruBlanketter(forms: SruForm[], created = new Date()): string {
  const lines: string[] = [];
  for (const f of forms) {
    lines.push(`#BLANKETT ${f.form}`, `#IDENTITET ${sruId(f.id, created)} ${stamp(created)}`);
    if (f.name) lines.push(`#NAMN ${clean(f.name)}`);
    for (const [code, value] of f.fields) lines.push(`#UPPGIFT ${code} ${clean(value)}`);
    lines.push("#BLANKETTSLUT");
  }
  lines.push("#FIL_SLUT");
  return lines.join("\n") + "\n";
}

/** Blankettkod för NE: inkomståret är det år räkenskapsåret slutar, perioden är alltid P4 för bilagor till INK1. */
export const neFormCode = (end: string) => `NE-${end.slice(0, 4)}P4`;

/** Text till ISO 8859-1. Tecken utanför teckenuppsättningen blir "?". */
export function encodeLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    out[i] = c < 256 ? c : 63;
  }
  return out;
}
