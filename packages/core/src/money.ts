/**
 * Belopp lagras alltid som heltal i öre för att undvika avrundningsfel.
 */
export type Ore = number;

/** "1234.50", "-12", "1234,5" -> öre. Kastar fel vid ogiltigt belopp. */
export function parseAmount(text: string): Ore {
  const s = text.trim().replace(",", ".");
  const m = /^([+-])?(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) throw new Error(`Ogiltigt belopp: "${text}"`);
  const sign = m[1] === "-" ? -1 : 1;
  const kronor = Number(m[2]);
  const ore = Number((m[3] ?? "").padEnd(2, "0"));
  const value = sign * (kronor * 100 + ore);
  return value === 0 ? 0 : value; // undvik -0
}

/** öre -> "1234.50" (SIE-format, punkt som decimaltecken). */
export function formatAmount(ore: Ore): string {
  const sign = ore < 0 ? "-" : "";
  const abs = Math.abs(ore);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/** öre -> "1 234,50" för visning på svenska. */
export function formatSek(ore: Ore): string {
  const sign = ore < 0 ? "−" : "";
  const abs = Math.abs(ore);
  const kr = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return `${sign}${kr},${String(abs % 100).padStart(2, "0")}`;
}
