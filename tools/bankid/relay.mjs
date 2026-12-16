#!/usr/bin/env node
/**
 * BankID-relä: en liten Node-tjänst som gör mTLS-anropen till BankID åt Workern.
 *
 * Varför? BankID:s RP-API kräver ömsesidig TLS:
 *   1. Vi visar vårt klientcertifikat (RP-certifikatet). Det är så BankID vet vem vi är.
 *   2. BankID visar ett servercertifikat som är utfärdat av BankID:s EGEN rot-CA,
 *      inte av en publik CA. Vi ska lita på just den roten och inget annat.
 * Node klarar båda. En Cloudflare Worker klarar punkt 1 (mTLS-bindning), men litar bara
 * på publika CA:er och kan därför vägra punkt 2.
 *
 * Workern skickar  POST http://127.0.0.1:8788/<metod>  (auth, sign, collect, cancel)
 * och reläet skickar vidare till  <BANKID_API_URL>/<metod>  med certifikaten.
 * Svaret skickas tillbaka oförändrat.
 *
 * Start (från repots rot):  npm run bankid:relay -w @aa/api
 * Inställningar (miljövariabler, alla valfria för testmiljön):
 *   BANKID_API_URL   standard https://appapi2.test.bankid.com/rp/v6.0
 *   BANKID_CERT      klientcertifikat, PEM   (standard apps/api/.bankid/test-client.crt.pem)
 *   BANKID_KEY       privat nyckel, PEM      (standard apps/api/.bankid/test-client.key.pem)
 *   BANKID_CA        BankID:s rot-CA, PEM    (standard tools/bankid/certs/test-root-ca.pem)
 *   HOST, PORT       standard 127.0.0.1 och 8788 (lyssnar bara på den egna datorn)
 *   RELAY_SECRET     om satt måste anropen ha samma värde i X-Relay-Secret
 *
 * Reläet loggar bara metod, status och tid, aldrig innehållet (där finns personnummer).
 */
import { readFileSync } from "node:fs";
import { request as httpsRequest, Agent } from "node:https";
import { createServer as createHttpServer } from "node:http";
import { X509Certificate, timingSafeEqual } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");

export const METHODS = new Set(["auth", "sign", "collect", "cancel"]);

export function loadConfig(env = process.env) {
  return {
    apiUrl: (env.BANKID_API_URL ?? "https://appapi2.test.bankid.com/rp/v6.0").replace(/\/+$/, ""),
    certPath: env.BANKID_CERT ?? resolve(root, "apps/api/.bankid/test-client.crt.pem"),
    keyPath: env.BANKID_KEY ?? resolve(root, "apps/api/.bankid/test-client.key.pem"),
    caPath: env.BANKID_CA ?? resolve(here, "certs/test-root-ca.pem"),
    host: env.HOST ?? "127.0.0.1",
    port: Number(env.PORT ?? 8788),
    secret: env.RELAY_SECRET ?? "",
  };
}

/** Översätter Nodes TLS-fel till samma felkoder som Workern använder. */
export function classifyError(err) {
  const code = String(err?.code ?? "");
  const msg = String(err?.message ?? err);
  if (/alert (bad certificate|certificate required|unknown ca|certificate unknown)/i.test(msg)) {
    return { errorCode: "clientCertificateRejected", details: `BankID godtog inte klientcertifikatet: ${msg}` };
  }
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS_CERT_ALTNAME/.test(code)) return { errorCode: "serverNotTrusted", details: `${code}: ${msg}` };
  return { errorCode: "unreachable", details: `${code} ${msg}`.trim() };
}

export function createRelay(cfg, { forward } = {}) {
  let send = forward;
  if (!send) {
    const agent = new Agent({
      cert: readFileSync(cfg.certPath),
      key: readFileSync(cfg.keyPath),
      // `ca` ersätter de vanliga publika rotcertifikaten: vi litar BARA på BankID:s rot.
      ca: readFileSync(cfg.caPath),
      keepAlive: true,
      minVersion: "TLSv1.2",
    });
    send = (method, body) =>
      new Promise((ok, fail) => {
        const req = httpsRequest(
          `${cfg.apiUrl}/${method}`,
          { method: "POST", agent, headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) }, timeout: 15_000 },
          (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => ok({ status: res.statusCode ?? 502, body: Buffer.concat(chunks).toString("utf8") }));
          },
        );
        req.on("timeout", () => req.destroy(Object.assign(new Error("Tidsgräns mot BankID"), { code: "ETIMEDOUT" })));
        req.on("error", fail);
        req.end(body);
      });
  }

  const reply = (res, status, obj) => {
    const text = typeof obj === "string" ? obj : JSON.stringify(obj);
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(text);
  };

  return createHttpServer(async (req, res) => {
    const started = Date.now();
    const method = (req.url ?? "").replace(/^\/+/, "").split("?")[0];
    if (req.method === "GET" && method === "health") return reply(res, 200, { ok: true, apiUrl: cfg.apiUrl });
    if (req.method !== "POST" || !METHODS.has(method)) return reply(res, 404, { errorCode: "notFound", details: "Tillåtna metoder: POST /auth, /sign, /collect, /cancel" });
    // Bara Workern ska kunna anropa reläet, inte en webbsida i din webbläsare. Webbläsare skickar alltid Origin
    // vid POST, och kan inte skicka application/json till en annan adress utan förfrågan som reläet inte besvarar.
    if (req.headers.origin) return reply(res, 403, { errorCode: "forbidden", details: "Anrop från webbläsare tas inte emot" });
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) return reply(res, 415, { errorCode: "unsupportedMediaType", details: "Content-Type ska vara application/json" });
    if (cfg.secret) {
      const given = Buffer.from(String(req.headers["x-relay-secret"] ?? ""));
      const want = Buffer.from(cfg.secret);
      if (given.length !== want.length || !timingSafeEqual(given, want)) return reply(res, 401, { errorCode: "relayUnauthorized", details: "Fel X-Relay-Secret" });
    }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks).toString("utf8");
    try {
      const r = await send(method, body);
      console.log(`${new Date().toISOString()} ${method} -> ${r.status} (${Date.now() - started} ms)`);
      reply(res, r.status, r.body || "{}");
    } catch (e) {
      const err = classifyError(e);
      console.error(`${new Date().toISOString()} ${method} -> FEL ${err.errorCode}: ${err.details}`);
      reply(res, 502, err);
    }
  });
}

function describe(path) {
  const c = new X509Certificate(readFileSync(path));
  return `${c.subject.replace(/\n/g, ", ")}  (giltigt till ${c.validTo})`;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const cfg = loadConfig();
  for (const [label, p] of [["Klientcertifikat", cfg.certPath], ["Privat nyckel", cfg.keyPath], ["BankID rot-CA", cfg.caPath]]) {
    try {
      readFileSync(p);
    } catch {
      console.error(`${label} saknas: ${p}\nKör först:  npm run bankid:testcert -w @aa/api`);
      process.exit(1);
    }
  }
  console.log(`BankID-relä\n  API:        ${cfg.apiUrl}\n  Klient:     ${describe(cfg.certPath)}\n  Litar på:   ${describe(cfg.caPath)}`);
  createRelay(cfg).listen(cfg.port, cfg.host, () => {
    console.log(`  Lyssnar på: http://${cfg.host}:${cfg.port}${cfg.secret ? "  (kräver X-Relay-Secret)" : ""}\nTryck Ctrl+C för att stoppa.`);
  });
}
