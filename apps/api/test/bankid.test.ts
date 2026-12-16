import { afterEach, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { bankIdAuth, bankIdCollect, BankIdError, bankIdTransport, qrData } from "../src/bankid";
import type { Env } from "../src/env";
// @ts-expect-error JavaScript-modul utan typer
import { classifyError, createRelay } from "../../../tools/bankid/relay.mjs";

const baseEnv = { BANKID_MODE: "test", BANKID_API_URL: "https://appapi2.test.bankid.com/rp/v6.0" } as Env;

describe("QR-kod", () => {
  it("följer BankID:s exempel (qrStartToken, sekunder, HMAC-SHA256)", async () => {
    const qr = await qrData("67df3917-fa0d-44e5-b327-edcc928297f8", "d28db9a7-4cde-429e-a983-359be676944c", 1000, 1000);
    expect(qr).toBe("bankid.67df3917-fa0d-44e5-b327-edcc928297f8.0.dc69358e712458a66a7525beef148ae8526b1c71610eff2c16cdffb4cdac9bf8");
  });
  it("räknar hela sekunder sedan start", async () => {
    expect((await qrData("t", "s", 0, 2999)).split(".")[2]).toBe("2");
  });
});

describe("Vägen till BankID", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("använder reläet när BANKID_RELAY_URL är satt", async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return Response.json({ orderRef: "o", autoStartToken: "a", qrStartToken: "q", qrStartSecret: "s" });
    });
    const env = { ...baseEnv, BANKID_RELAY_URL: "http://127.0.0.1:8788/", BANKID_RELAY_SECRET: "hemligt" } as Env;
    expect(bankIdTransport(env)).toBe("relay");
    const r = await bankIdAuth(env, "1.2.3.4");
    expect(r.orderRef).toBe("o");
    expect(calls[0].url).toBe("http://127.0.0.1:8788/auth");
    expect(calls[0].headers["X-Relay-Secret"]).toBe("hemligt");
    const body = JSON.parse(calls[0].body);
    expect(body.endUserIp).toBe("1.2.3.4");
    expect(new TextDecoder().decode(Uint8Array.from(atob(body.userVisibleData), (c) => c.charCodeAt(0)))).toBe("Logga in i AgileAccounting");
  });

  it("använder mTLS-bindningen annars", async () => {
    const urls: string[] = [];
    const env = { ...baseEnv, BANKID_CERT: { fetch: async (u: string) => (urls.push(u), Response.json({ orderRef: "x", status: "pending", hintCode: "started" })) } } as unknown as Env;
    expect(bankIdTransport(env)).toBe("mtls");
    const r = await bankIdCollect(env, "x", 0);
    expect(r.status).toBe("pending");
    expect(urls).toEqual(["https://appapi2.test.bankid.com/rp/v6.0/collect"]);
  });

  it("säger tydligt till när certifikatbindningen saknas", async () => {
    await expect(bankIdAuth(baseEnv, "1.2.3.4")).rejects.toMatchObject({ errorCode: "noCertificate" });
  });

  it("tolkar Cloudflares 526 som att BankID:s servercertifikat inte godtas", async () => {
    const env = { ...baseEnv, BANKID_CERT: { fetch: async () => new Response("", { status: 526 }) } } as unknown as Env;
    await expect(bankIdAuth(env, "1.2.3.4")).rejects.toMatchObject({ errorCode: "serverNotTrusted" });
  });

  it("för vidare BankID:s felkoder", async () => {
    const env = { ...baseEnv, BANKID_CERT: { fetch: async () => Response.json({ errorCode: "alreadyInProgress", details: "x" }, { status: 400 }) } } as unknown as Env;
    const err = await bankIdAuth(env, "1.2.3.4").catch((e) => e);
    expect(err).toBeInstanceOf(BankIdError);
    expect(err.errorCode).toBe("alreadyInProgress");
  });
});

describe("BankID-reläet", () => {
  const json = { "Content-Type": "application/json" };
  async function start(secret = "") {
    const seen: string[] = [];
    const server = createRelay({ secret, apiUrl: "x" }, { forward: async (m: string, b: string) => (seen.push(`${m} ${b}`), { status: 200, body: '{"ok":1}' }) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { url, seen, close: () => new Promise((r) => server.close(r)) };
  }

  it("skickar bara vidare BankID:s metoder", async () => {
    const r = await start();
    expect((await fetch(`${r.url}/auth`, { method: "POST", body: "{}", headers: json })).status).toBe(200);
    expect((await fetch(`${r.url}/../etc`, { method: "POST", body: "{}", headers: json })).status).toBe(404);
    expect((await fetch(`${r.url}/collect`)).status).toBe(404);
    expect(r.seen).toEqual(["auth {}"]);
    await r.close();
  });

  it("kräver hemligheten om den är satt", async () => {
    const r = await start("abc");
    expect((await fetch(`${r.url}/auth`, { method: "POST", body: "{}", headers: json })).status).toBe(401);
    expect((await fetch(`${r.url}/auth`, { method: "POST", body: "{}", headers: { ...json, "X-Relay-Secret": "abc" } })).status).toBe(200);
    await r.close();
  });

  it("tar inte emot anrop från webbläsare eller utan JSON", async () => {
    const r = await start();
    expect((await fetch(`${r.url}/auth`, { method: "POST", body: "{}", headers: { ...json, Origin: "https://evil.example" } })).status).toBe(403);
    expect((await fetch(`${r.url}/auth`, { method: "POST", body: "{}", headers: { "Content-Type": "text/plain" } })).status).toBe(415);
    expect(r.seen).toEqual([]);
    await r.close();
  });

  it("översätter TLS-fel", () => {
    expect(classifyError({ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE", message: "x" }).errorCode).toBe("serverNotTrusted");
    expect(classifyError({ code: "ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED", message: "tlsv13 alert certificate required" }).errorCode).toBe("clientCertificateRejected");
    expect(classifyError({ code: "ECONNREFUSED", message: "refused" }).errorCode).toBe("unreachable");
  });
});
