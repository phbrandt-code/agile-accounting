export const newId = () => crypto.randomUUID();

export async function sha256Hex(data: ArrayBuffer | Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(bytes = 32): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Endast siffror, sista 10 (personnummer med sekel jämförs mot 10-siffrigt orgnr). */
export const orgKey = (orgNr: string) => orgNr.replace(/\D/g, "").slice(-10);

export function audit(
  db: D1Database,
  e: { companyId?: string | null; userId?: string | null; action: string; entity?: string; entityId?: string; details?: unknown },
) {
  return db
    .prepare("INSERT INTO audit_log (company_id, user_id, action, entity, entity_id, details) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(e.companyId ?? null, e.userId ?? null, e.action, e.entity ?? null, e.entityId ?? null, e.details === undefined ? null : JSON.stringify(e.details));
}

/**
 * Bygger INSERT med många rader per sats. D1 tillåter högst 100 parametrar
 * per sats, så raderna delas upp i lagom stora bitar.
 */
export function multiInsert(db: D1Database, head: string, columns: number, rows: unknown[][], tail = ""): D1PreparedStatement[] {
  const per = Math.max(1, Math.floor(100 / columns));
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const placeholders = chunk.map(() => `(${Array(columns).fill("?").join(",")})`).join(",");
    out.push(db.prepare(`${head} VALUES ${placeholders} ${tail}`).bind(...chunk.flat()));
  }
  return out;
}
