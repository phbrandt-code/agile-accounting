/**
 * Läser in en bankfil som en tabell med textceller, oavsett om banken exporterar
 * CSV/textfil, en "Excel-fil" som egentligen är en HTML-tabell, eller en riktig .xlsx.
 */

/** Tecken 0x80–0x9F i Windows-1252 (resten av 0x00–0xFF är samma som Latin-1). */
const CP1252_HIGH = "€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ";

/** UTF-8 (med eller utan BOM), UTF-16 med BOM, annars Windows-1252 (äldre svenska bankexporter). */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start));
  } catch {
    let s = "";
    for (const b of bytes) s += b >= 0x80 && b < 0xa0 ? CP1252_HIGH[b - 0x80] : String.fromCharCode(b);
    return s;
  }
}

/** Väljer avgränsare (; tab , |) som ger flest kolumner jämnt fördelat över de första raderna. */
export function sniffDelimiter(text: string): string {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 30);
  let best = ";";
  let bestScore = 0;
  for (const d of [";", "\t", ",", "|"]) {
    const counts = lines.map((l) => countOutsideQuotes(l, d));
    // Raden med flest avgränsare är troligen rubrikraden; räkna hur många rader som har lika många.
    const max = Math.max(0, ...counts);
    if (max === 0) continue;
    const same = counts.filter((n) => n === max).length;
    const score = same * 100 + max;
    if (score > bestScore) [best, bestScore] = [d, score];
  }
  return best;
}

function countOutsideQuotes(line: string, d: string): number {
  let n = 0;
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === d && !q) n++;
  }
  return n;
}

/** CSV med citattecken ("a;b" och "" inuti), radbrytningar inne i citat tillåts. */
export function parseCsv(text: string, delimiter = sniffDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"') {
        if (text[i + 1] === '"') (cell += '"'), i++;
        else q = false;
      } else cell += ch;
    } else if (ch === '"' && cell.trim() === "") {
      q = true;
      cell = "";
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", aring: "å", auml: "ä", ouml: "ö", Aring: "Å", Auml: "Ä", Ouml: "Ö", eacute: "é", Eacute: "É", uuml: "ü", Uuml: "Ü", euro: "€", ndash: "–", mdash: "—",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Tabellerna i en HTML-fil (vissa banker sparar "Excel" som HTML). Alla tabeller läggs efter varandra. */
export function parseHtmlTable(html: string): string[][] {
  const rows: string[][] = [];
  for (const tr of html.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<tr\b|<\/table>|$)/gi)) {
    const cells = [...tr[1]!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)(?=<t[dh]\b|<\/tr>|$)/gi)].map((m) =>
      decodeEntities(m[1]!.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]*>/g, "")).replace(/\s+/g, " ").trim(),
    );
    if (cells.some((c) => c !== "")) rows.push(cells);
  }
  return rows;
}

// ---------- .xlsx (zip med XML) ----------

/** Största tillåtna storlek för en uppackad del av en xlsx-fil. */
export const MAX_UNZIPPED = 50 * 1024 * 1024;

interface ZipEntry { name: string; method: number; compressed: number; offset: number }

function zipEntries(b: Uint8Array): ZipEntry[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Filen är ingen giltig xlsx (zip)");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count && dv.getUint32(p, true) === 0x02014b50; i++) {
    const nameLen = dv.getUint16(p + 28, true);
    const extra = dv.getUint16(p + 30, true);
    const comment = dv.getUint16(p + 32, true);
    out.push({
      name: new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLen)),
      method: dv.getUint16(p + 10, true),
      compressed: dv.getUint32(p + 20, true),
      offset: dv.getUint32(p + 42, true),
    });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

async function zipRead(b: Uint8Array, e: ZipEntry): Promise<string> {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  const data = b.subarray(start, start + e.compressed);
  if (e.method === 0) return new TextDecoder().decode(data);
  if (e.method !== 8) throw new Error("Okänd komprimering i xlsx-filen");
  const DS = (globalThis as unknown as { DecompressionStream: new (f: string) => { readable: unknown; writable: unknown } }).DecompressionStream;
  const stream = new Blob([data as never]).stream().pipeThrough(new DS("deflate-raw") as never) as ReadableStream<Uint8Array>;
  // Tak för uppackad storlek, så att en "zip-bomb" (liten fil som packas upp till gigabyte) inte fyller minnet.
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_UNZIPPED) {
      await reader.cancel();
      throw new Error("xlsx-filen är för stor uppackad");
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) out.set(p, (at += p.length) - p.length);
  return new TextDecoder().decode(out);
}

const colIndex = (ref: string) => {
  let n = 0;
  for (const ch of ref.replace(/\d+$/, "")) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/** Första kalkylbladet i en .xlsx-fil som tabell. Datum som Excel lagrar som tal blir YYYY-MM-DD om cellen är datumformaterad. */
export async function parseXlsx(bytes: Uint8Array): Promise<string[][]> {
  const entries = zipEntries(bytes);
  const get = (name: string) => entries.find((e) => e.name.toLowerCase() === name.toLowerCase());
  const shared: string[] = [];
  const ss = get("xl/sharedStrings.xml");
  if (ss)
    for (const si of (await zipRead(bytes, ss)).matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g))
      shared.push(decodeEntities([...si[1]!.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")));

  // Vilka stilar som är datumformat (inbyggda 14–22 och egna format med d/m/y).
  const dateStyles = new Set<number>();
  const st = get("xl/styles.xml");
  if (st) {
    const xml = await zipRead(bytes, st);
    const custom = new Map<number, string>();
    for (const m of xml.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) custom.set(Number(m[1]), decodeEntities(m[2]!));
    const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? "";
    [...xfs.matchAll(/<xf\b([^>]*)\/?>/g)].forEach((m, i) => {
      const id = Number(/numFmtId="(\d+)"/.exec(m[1]!)?.[1] ?? 0);
      const code = custom.get(id)?.replace(/"[^"]*"|\[[^\]]*\]/g, "") ?? "";
      if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || /[dy]/i.test(code)) dateStyles.add(i);
    });
  }

  const sheets = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.name)).sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
  if (!sheets.length) throw new Error("Hittar inget kalkylblad i xlsx-filen");
  const xml = await zipRead(bytes, sheets[0]!);
  const rows: string[][] = [];
  for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    let next = 0;
    for (const c of r[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!;
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const idx = ref ? colIndex(ref) : next;
      next = idx + 1;
      const t = /\bt="(\w+)"/.exec(attrs)?.[1];
      const s = Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? -1);
      const body = c[2] ?? "";
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let val = "";
      if (t === "s") val = shared[Number(v)] ?? "";
      else if (t === "inlineStr") val = decodeEntities([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));
      else if (v != null) {
        val = decodeEntities(v);
        if (t !== "str" && dateStyles.has(s) && /^\d+(\.\d+)?$/.test(val)) val = excelDate(Number(val));
      }
      row[idx] = val.trim();
    }
    const filled = Array.from(row, (x) => x ?? "");
    if (filled.some((x) => x !== "")) rows.push(filled);
  }
  return rows;
}

/** Excels datumserie (dagar sedan 1899-12-30) till YYYY-MM-DD. */
export const excelDate = (serial: number) => new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 864e5).toISOString().slice(0, 10);

export type TableKind = "csv" | "html" | "xlsx";

/** Gör om filen till en tabell. Kastar fel med svensk text om formatet inte går att läsa. */
export async function readTable(bytes: Uint8Array): Promise<{ kind: TableKind; rows: string[][] }> {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return { kind: "xlsx", rows: await parseXlsx(bytes) };
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0)
    throw new Error("Filen är i det gamla Excel-formatet (.xls). Öppna den i Excel och spara som .xlsx eller CSV, eller välj ett annat format i banken.");
  const text = decodeText(bytes);
  if (/<table\b/i.test(text.slice(0, 200_000))) return { kind: "html", rows: parseHtmlTable(text) };
  return { kind: "csv", rows: parseCsv(text) };
}
