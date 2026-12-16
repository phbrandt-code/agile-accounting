import type { MiddlewareHandler } from "hono";
import type { AppEnv, Env } from "./env";

/**
 * Skydd med Cloudflare Access så länge appen loggar in med låtsas-BankID.
 *
 * Access stoppar obehöriga redan innan Workern körs. Här kontrolleras dessutom
 * att varje anrop bär en giltig Access-token (JWT i Cf-Access-Jwt-Assertion),
 * så att appen inte kan nås förbi Access, till exempel om skyddet slås av.
 * Utan Access-inställningar vägrar appen att svara med låtsasinloggning utanför
 * den egna datorn.
 */

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

interface Jwk { kid: string; kty: string; n: string; e: string; alg?: string }
let keyCache: { url: string; at: number; keys: Map<string, CryptoKey> } | null = null;
/** Bara för tester. */
export const resetAccessKeyCache = () => void (keyCache = null);

async function accessKeys(teamDomain: string, fetcher: typeof fetch = fetch, kid?: string): Promise<Map<string, CryptoKey>> {
  const url = `${teamDomain.replace(/\/+$/, "")}/cdn-cgi/access/certs`;
  // Nycklarna byts regelbundet: hämta igen efter en timme, eller om nyckeln inte finns bland de sparade.
  // Ett okänt nyckel-id ger ny hämtning högst en gång i minuten, så att falska token inte kan tvinga fram en hämtning per anrop.
  if (keyCache && keyCache.url === url) {
    const age = Date.now() - keyCache.at;
    if (age < 3600_000 && (!kid || keyCache.keys.has(kid) || age < 60_000)) return keyCache.keys;
  }
  const res = await fetcher(url);
  if (!res.ok) throw new Error(`Kunde inte hämta Access-nycklar (${res.status})`);
  const { keys } = (await res.json()) as { keys: Jwk[] };
  const map = new Map<string, CryptoKey>();
  for (const k of keys) {
    if (k.kty !== "RSA") continue;
    map.set(k.kid, await crypto.subtle.importKey("jwk", { kty: "RSA", n: k.n, e: k.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  keyCache = { url, at: Date.now(), keys: map };
  return map;
}

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

/** Kontrollerar en Access-JWT: signatur (RS256), utfärdare, publik (AUD) och giltighetstid. Returnerar e-postadressen. */
export async function verifyAccessJwt(token: string, teamDomain: string, aud: string, fetcher?: typeof fetch, now = Date.now()): Promise<string> {
  const [h, p, s] = token.split(".");
  if (!h || !p || !s) throw new Error("Ogiltig token");
  const header = JSON.parse(new TextDecoder().decode(b64url(h))) as { alg: string; kid: string };
  if (header.alg !== "RS256") throw new Error("Fel algoritm");
  const key = (await accessKeys(teamDomain, fetcher, header.kid)).get(header.kid);
  if (!key) throw new Error("Okänd nyckel");
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error("Fel signatur");
  const claims = JSON.parse(new TextDecoder().decode(b64url(p))) as { aud: string | string[]; iss: string; exp: number; nbf?: number; email?: string };
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(aud)) throw new Error("Fel AUD");
  if (claims.iss.replace(/\/+$/, "") !== teamDomain.replace(/\/+$/, "")) throw new Error("Fel utfärdare");
  if (claims.exp * 1000 < now || (claims.nbf && claims.nbf * 1000 > now + 60_000)) throw new Error("Token har gått ut");
  return claims.email ?? "";
}

export const accessConfigured = (env: Env) => !!(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);

/** E-postadresser som får använda appen (ACCESS_ALLOWED_EMAILS, kommaseparerade). Tom lista = ingen begränsning. */
export const allowedEmails = (env: Env) =>
  (env.ACCESS_ALLOWED_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

/**
 * Lokal utveckling utan Access. Kräver både att LOCAL_DEV är "true" (bara i wranglers översta vars;
 * under env.production är den "false") och att adressen är den egna datorn. Värdnamnet ensamt räcker inte,
 * eftersom Host-headern kan sättas av den som anropar.
 */
export const isLocalDev = (env: Env, url: string) => env.LOCAL_DEV === "true" && LOCAL.has(new URL(url).hostname);

export const requireAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (isLocalDev(c.env, c.req.url)) return next();
  if (!accessConfigured(c.env)) {
    if (c.env.BANKID_MODE === "mock") {
      return c.text("Appen är inte skyddad: Cloudflare Access är inte inställt (ACCESS_TEAM_DOMAIN och ACCESS_AUD). Se README, Driftsätta på Cloudflare.", 503);
    }
    return next(); // Riktigt BankID skyddar inloggningen.
  }
  const allowed = allowedEmails(c.env);
  if (c.env.BANKID_MODE === "mock" && !allowed.length) {
    // Med låtsas-BankID är Access det enda skyddet. Då måste appen själv veta vem som får komma in,
    // så att en för bred Access-policy inte räcker för att nå bokföringen.
    return c.text("Appen är inte skyddad: ACCESS_ALLOWED_EMAILS saknas (se README, Driftsätta på Cloudflare).", 503);
  }
  const token = c.req.header("Cf-Access-Jwt-Assertion");
  if (!token) return c.text("Inloggning via Cloudflare Access krävs", 403);
  let email: string;
  try {
    email = await verifyAccessJwt(token, c.env.ACCESS_TEAM_DOMAIN!, c.env.ACCESS_AUD!);
  } catch (e) {
    console.warn("access", (e as Error).message);
    return c.text("Åtkomst nekad", 403);
  }
  if (allowed.length && !allowed.includes(email.toLowerCase())) {
    console.warn("access: e-postadressen finns inte i ACCESS_ALLOWED_EMAILS");
    return c.text("Åtkomst nekad", 403);
  }
  c.set("accessEmail", email);
  return next();
};
