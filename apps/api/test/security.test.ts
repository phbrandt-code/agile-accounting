import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { allowedEmails, isLocalDev, requireAccess } from "../src/access";
import { pdfFromHeader } from "../src/ai";
import { contentMatches } from "../src/attachments";
import type { AppEnv, Env } from "../src/env";
import { sameOriginOnly, securityHeaders } from "../src/security";

function app() {
  const a = new Hono<AppEnv>();
  a.use("*", securityHeaders);
  a.use("*", requireAccess);
  a.use("/api/*", sameOriginOnly);
  a.get("/", (c) => c.text("sida"));
  a.post("/api/x", (c) => c.json({ ok: true }));
  a.get("/api/file", (c) => new Response("x", { headers: { "Content-Security-Policy": "default-src 'none'", "X-Frame-Options": "SAMEORIGIN" } }));
  return a;
}
const env = (e: Partial<Env>) => ({ BANKID_MODE: "mock", ...e }) as Env;

describe("Cloudflare Access i Workern", () => {
  it("släpper bara igenom localhost när LOCAL_DEV är satt", async () => {
    expect(isLocalDev(env({ LOCAL_DEV: "true" }), "http://localhost:8787/")).toBe(true);
    expect(isLocalDev(env({}), "http://localhost:8787/")).toBe(false);
    expect(isLocalDev(env({ LOCAL_DEV: "true" }), "https://agile.example.workers.dev/")).toBe(false);
    // Host: localhost mot produktionen (utan LOCAL_DEV) ska inte räcka.
    const res = await app().request("http://localhost/", {}, env({ ACCESS_TEAM_DOMAIN: "https://t.cloudflareaccess.com", ACCESS_AUD: "a", ACCESS_ALLOWED_EMAILS: "per@example.com" }));
    expect(res.status).toBe(403);
  });

  it("kräver ACCESS_ALLOWED_EMAILS med låtsas-BankID", async () => {
    const res = await app().request("https://agile.example.workers.dev/", {}, env({ ACCESS_TEAM_DOMAIN: "https://t.cloudflareaccess.com", ACCESS_AUD: "a" }));
    expect(res.status).toBe(503);
  });

  it("läser listan med e-postadresser", () => {
    expect(allowedEmails(env({ ACCESS_ALLOWED_EMAILS: " Per@Example.com, ,b@c.se" }))).toEqual(["per@example.com", "b@c.se"]);
  });

  it("säger inte varför en token nekas", async () => {
    const res = await app().request(
      "https://agile.example.workers.dev/",
      { headers: { "Cf-Access-Jwt-Assertion": "a.b.c" } },
      env({ ACCESS_TEAM_DOMAIN: "https://t.cloudflareaccess.com", ACCESS_AUD: "a", ACCESS_ALLOWED_EMAILS: "per@example.com" }),
    );
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Åtkomst nekad");
  });
});

describe("CSRF-skydd", () => {
  const local = env({ LOCAL_DEV: "true" });
  const post = (headers: Record<string, string>) => app().request("http://localhost/api/x", { method: "POST", headers }, local);
  it("godtar anrop från appen och anrop utan webbläsare", async () => {
    expect((await post({ "Sec-Fetch-Site": "same-origin", Origin: "http://localhost" })).status).toBe(200);
    expect((await post({ Origin: "http://localhost" })).status).toBe(200);
    expect((await post({})).status).toBe(200);
  });
  it("nekar anrop från andra sidor, även på samma workers.dev-underdomän", async () => {
    expect((await post({ "Sec-Fetch-Site": "same-site", Origin: "https://spel.adaptive-demo.workers.dev" })).status).toBe(403);
    expect((await post({ "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await post({ Origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("Säkerhetsheaders", () => {
  it("sätts på sidorna", async () => {
    const res = await app().request("http://localhost/", {}, env({ LOCAL_DEV: "true" }));
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Referrer-Policy")).toBe("same-origin");
  });
  it("skriver inte över underlagens egna headers", async () => {
    const res = await app().request("http://localhost/api/file", {}, env({ LOCAL_DEV: "true" }));
    expect(res.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    expect(res.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
  });
});

describe("Filtyp mot innehåll", () => {
  const b = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  it("känner igen vanliga format", () => {
    expect(contentMatches("application/pdf", b("%PDF-1.7\n"))).toBe(true);
    expect(contentMatches("image/jpeg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(contentMatches("image/png", b("\x89PNG\r\n\x1a\n...."))).toBe(true);
    expect(contentMatches("image/gif", b("GIF89a"))).toBe(true);
    expect(contentMatches("image/webp", b("RIFF\0\0\0\0WEBP"))).toBe(true);
    expect(contentMatches("image/heic", b("\0\0\0\x18ftypheic"))).toBe(true);
  });
  it("nekar fel innehåll", () => {
    expect(contentMatches("application/pdf", b("<html><script>"))).toBe(false);
    expect(contentMatches("image/png", b("<svg onload=x>"))).toBe(false);
  });
  it("PDF med skräp före huvudet godtas och skickas till Claude från %PDF", () => {
    const withJunk = b("\x0a\x8c\xa8\x03%PDF-1.5\n...");
    expect(contentMatches("application/pdf", withJunk)).toBe(true);
    expect(String.fromCharCode(...pdfFromHeader(withJunk).subarray(0, 5))).toBe("%PDF-");
    const clean = b("%PDF-1.7\n");
    expect(pdfFromHeader(clean)).toBe(clean);
  });
});
