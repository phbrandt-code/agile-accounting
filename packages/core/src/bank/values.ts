import type { Ore } from "../money";
import { excelDate } from "./table";

/**
 * Belopp som banker skriver dem: "-1 234,50", "1.234,50", "1,234.50", "−12,00", "12,5 kr", "(12,00)".
 * Returnerar öre eller null.
 */
export function parseBankAmount(raw: string): Ore | null {
  let s = raw.replace(/[\s  ']/g, "").replace(/[−–]/g, "-").replace(/(kr|sek)$/i, "");
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) (neg = true), (s = s.slice(1, -1));
  if (s.endsWith("-")) (neg = !neg), (s = s.slice(0, -1));
  if (s.startsWith("-")) (neg = !neg), (s = s.slice(1));
  else if (s.startsWith("+")) s = s.slice(1);
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    // Den sista är decimaltecknet, den andra tusentalsavgränsare.
    s = lastComma > lastDot ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (lastComma >= 0) {
    s = /^\d{1,3}(,\d{3})+$/.test(s) && !/,\d{1,2}$/.test(s) ? s.replace(/,/g, "") : s.replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3}){2,}$/.test(s)) s = s.replace(/\./g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [kr, dec = ""] = s.split(".");
  if (dec.length > 2 && /[1-9]/.test(dec.slice(2))) {
    // Excel lagrar ibland 12.300000000000001; avrunda till öre.
    const v = Math.round(Number(s) * 100);
    return neg && v ? -v : v;
  }
  const v = Number(kr) * 100 + Number(dec.slice(0, 2).padEnd(2, "0"));
  return neg && v ? -v : v;
}

const valid = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};
const iso = (y: number, m: number, d: number) => (valid(y, m, d) ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null);

/** Datum som banker skriver dem: 2024-03-05, 20240305, 24-03-05, 05.03.2024, 05/03/2024, eller Excels datumserie. */
export function parseBankDate(raw: string): string | null {
  const s = raw.trim();
  let m = /^(\d{4})-?(\d{2})-?(\d{2})(?:[T ].*)?$/.exec(s);
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/.exec(s);
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{2})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return iso(2000 + +m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
  if (m) return iso(+m[3]!, +m[2]!, +m[1]!);
  if (/^\d{5}(\.\d+)?$/.test(s) && +s > 30000 && +s < 80000) return excelDate(+s);
  return null;
}
