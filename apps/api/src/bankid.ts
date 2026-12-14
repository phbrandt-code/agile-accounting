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

export type CollectResponse =
  | { orderRef: string; status: "pending"; hintCode: string }
  | { orderRef: string; status: "failed"; hintCode: string }
  | {
      orderRef: string;
      status: "complete";
      completionData: { user: { personalNumber: string; name: string; givenName: string; surname: string } };
    };

export class BankIdError extends Error {
  constructor(public status: number, public errorCode: string, public details?: string) {
    super(`BankID ${status} ${errorCode}${details ? `: ${details}` : ""}`);
  }
}

async function call<T>(env: Env, method: string, body: unknown): Promise<T> {
  if (!env.BANKID_CERT) throw new BankIdError(500, "noCertificate", "mTLS-bindningen BANKID_CERT saknas");
  const res = await env.BANKID_CERT.fetch(`${env.BANKID_API_URL}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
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
  return call<AuthResponse>(env, "auth", { endUserIp });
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
