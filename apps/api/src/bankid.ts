import type { Env } from "./env";
import { hmacSha256Hex, randomToken } from "./util";

/**
 * Klient för BankID:s RP-API version 6.0.
 * Dokumentation: https://developers.bankid.com
 *
 * Flöde:
 *  1. auth    -> orderRef, autoStartToken, qrStartToken, qrStartSecret
 *  2. visa QR (uppdateras varje sekund) eller öppna BankID-appen med autoStartToken
 *  3. collect -> pending | failed | complete (med personnummer och namn)
 */

export interface AuthResponse {
  orderRef: string;
  autoStartToken: string;
  qrStartToken: string;
  qrStartSecret: string;
}

export interface CompletionUser {
  personalNumber: string;
  name: string;
  givenName: string;
  surname: string;
}

export type CollectResponse =
  | { orderRef: string; status: "pending"; hintCode: string }
  | { orderRef: string; status: "failed"; hintCode: string }
  | {
      orderRef: string;
      status: "complete";
      completionData: { user: CompletionUser; device?: { ipAddress: string }; bankIdIssueDate?: string; signature?: string; ocspResponse?: string };
    };

export class BankIdError extends Error {
  constructor(public status: number, public errorCode: string, public details?: string) {
    super(`BankID ${status} ${errorCode}${details ? `: ${details}` : ""}`);
  }
}

/**
 * Hur anropen når BankID. RP-API:et kräver ömsesidig TLS (mTLS):
 * vi visar vårt klientcertifikat (RP-certifikatet) och BankID visar ett servercertifikat
 * från BankID:s egen CA, som vi ska lita på i stället för de vanliga publika CA:erna.
 *
 *  - "relay": anropen går via en liten Node-tjänst (tools/bankid-relay) som har både
 *    klientcertifikatet och BankID:s rot-CA. Används lokalt och fungerar alltid.
 *  - "mtls": anropen görs direkt från Workern med Cloudflares mTLS-bindning (BANKID_CERT).
 *    Klientcertifikatet fungerar, men Cloudflare litar bara på publika CA:er, så det
 *    är inte säkert att BankID:s servercertifikat godtas. Fel visas då som "serverNotTrusted".
 */
export function bankIdTransport(env: Env): "relay" | "mtls" {
  return env.BANKID_RELAY_URL ? "relay" : "mtls";
}

async function send(env: Env, method: string, body: string): Promise<Response> {
  const init = { method: "POST", headers: { "Content-Type": "application/json" } as Record<string, string>, body };
  if (bankIdTransport(env) === "relay") {
    if (env.BANKID_RELAY_SECRET) init.headers["X-Relay-Secret"] = env.BANKID_RELAY_SECRET;
    return fetch(`${env.BANKID_RELAY_URL!.replace(/\/+$/, "")}/${method}`, init);
  }
  if (!env.BANKID_CERT) throw new BankIdError(500, "noCertificate", "mTLS-bindningen BANKID_CERT saknas (se README, BankID)");
  return env.BANKID_CERT.fetch(`${env.BANKID_API_URL.replace(/\/+$/, "")}/${method}`, init);
}

async function call<T>(env: Env, method: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await send(env, method, JSON.stringify(body));
  } catch (e) {
    if (e instanceof BankIdError) throw e;
    const msg = String(e);
    // Workers ger ett undantag (eller 525/526) när servercertifikatet inte är betrott.
    if (/certificate|TLS|SSL/i.test(msg)) throw new BankIdError(502, "serverNotTrusted", msg);
    throw new BankIdError(502, "unreachable", msg);
  }
  if (res.status === 525 || res.status === 526) {
    throw new BankIdError(502, "serverNotTrusted", `Cloudflare godtog inte BankID:s servercertifikat (HTTP ${res.status})`);
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { errorCode?: string; details?: string };
    throw new BankIdError(res.status, err.errorCode ?? "unknown", err.details);
  }
  return (await res.json()) as T;
}

export async function bankIdAuth(env: Env, endUserIp: string): Promise<AuthResponse> {
  if (env.BANKID_MODE === "mock") {
    return { orderRef: crypto.randomUUID(), autoStartToken: crypto.randomUUID(), qrStartToken: crypto.randomUUID(), qrStartSecret: randomToken() };
  }
  // endUserIp är användarens IP-adress som den ser ut för oss. BankID jämför den med
  // telefonens adress och kan varna om de skiljer sig mycket.
  // userVisibleData är texten som visas i BankID-appen (base64, UTF-8).
  return call<AuthResponse>(env, "auth", {
    endUserIp,
    userVisibleData: toBase64Utf8("Logga in i AgileAccounting"),
  });
}

export async function bankIdCollect(env: Env, orderRef: string, polls: number): Promise<CollectResponse> {
  if (env.BANKID_MODE === "mock") {
    // Låtsas att användaren skannar och signerar efter några sekunder.
    if (polls < 2) return { orderRef, status: "pending", hintCode: polls === 0 ? "outstandingTransaction" : "userSign" };
    const [givenName = "", ...rest] = env.MOCK_NAME.split(" ");
    return {
      orderRef,
      status: "complete",
      completionData: { user: { personalNumber: env.MOCK_PERSONAL_NUMBER, name: env.MOCK_NAME, givenName, surname: rest.join(" ") } },
    };
  }
  return call<CollectResponse>(env, "collect", { orderRef });
}

export async function bankIdCancel(env: Env, orderRef: string): Promise<void> {
  if (env.BANKID_MODE === "mock") return;
  await call(env, "cancel", { orderRef });
}

function toBase64Utf8(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}

/**
 * Animerad QR-kod enligt BankID: "bankid.<qrStartToken>.<sekunder>.<HMAC-SHA256(qrStartSecret, sekunder)>".
 * Beräknas på servern så att qrStartSecret aldrig skickas till webbläsaren.
 */
export async function qrData(qrStartToken: string, qrStartSecret: string, startedAtMs: number, nowMs = Date.now()): Promise<string> {
  const seconds = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const authCode = await hmacSha256Hex(qrStartSecret, String(seconds));
  return `bankid.${qrStartToken}.${seconds}.${authCode}`;
}

/** Svenska användarmeddelanden enligt BankID:s rekommendationer (urval). */
export function hintMessage(status: string, hintCode?: string): string {
  if (status === "pending") {
    switch (hintCode) {
      case "outstandingTransaction":
      case "noClient":
        return "Starta BankID-appen.";
      case "started":
        return "Söker efter BankID, det kan ta en liten stund …";
      case "userMrtd":
        return "Läs av ditt pass eller id-kort i BankID-appen.";
      case "userCallConfirm":
        return "Bekräfta i BankID-appen att du pratar med oss.";
      case "userSign":
        return "Skriv in din säkerhetskod i BankID-appen och välj Identifiera.";
      default:
        return "Identifiering pågår.";
    }
  }
  switch (hintCode) {
    case "expiredTransaction":
      return "BankID-appen svarar inte. Kontrollera att den är startad och att du har internetanslutning. Försök sedan igen.";
    case "certificateErr":
      return "Det BankID du försöker använda är för gammalt eller spärrat. Använd ett annat BankID eller skaffa ett nytt hos din bank.";
    case "userCancel":
      return "Åtgärden avbröts.";
    case "startFailed":
      return "BankID-appen verkar inte finnas i din dator eller telefon. Installera den och skaffa ett BankID hos din bank.";
    case "userDeclinedCall":
      return "Åtgärden avbröts.";
    default:
      return "Okänt fel. Försök igen.";
  }
}
