#!/usr/bin/env node
/**
 * Hämtar BankID:s publika testcertifikat för RP (FP Testcert) och gör om det till två PEM-filer:
 *   apps/api/.bankid/test-client.crt.pem   certifikatet
 *   apps/api/.bankid/test-client.key.pem   den privata nyckeln, utan lösenord
 * Båda behövs av reläet och av `wrangler mtls-certificate upload`. Mappen ignoreras av git.
 *
 * Certifikatet är publikt och samma för alla som testar mot BankID:s testmiljö
 * (lösenord qwerty123 enligt developers.bankid.com). Det fungerar bara i testmiljön.
 *
 * Kör:  npm run bankid:testcert -w @aa/api            (laddar ner zip-filen)
 *       npm run bankid:testcert -w @aa/api -- fil.zip (använder en zip du redan laddat ner)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
export const ZIP_URL = "https://cdn.bankid.com/tools/FPTestcert5_20240703.zip";
export const PASSPHRASE = "qwerty123";

/** Läser filerna i en zip-fil (bara det som behövs här: lagrade eller deflate-packade filer). */
export function unzip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Inte en zip-fil");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Trasig zip-fil");
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + size);
    if (!name.endsWith("/")) files.set(name, method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

/** Plockar ut certifikat och nyckel ur BankID:s PEM-fil och tar bort lösenordet på nyckeln. */
export function splitPem(pem, passphrase = PASSPHRASE) {
  const cert = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)?.[0];
  const key = pem.match(/-----BEGIN (?:ENCRYPTED )?PRIVATE KEY-----[\s\S]+?-----END (?:ENCRYPTED )?PRIVATE KEY-----/)?.[0];
  if (!cert || !key) throw new Error("PEM-filen saknar certifikat eller nyckel");
  const plainKey = createPrivateKey({ key, format: "pem", passphrase }).export({ type: "pkcs8", format: "pem" }).toString();
  return { cert: `${cert}\n`, key: plainKey };
}

async function main() {
  const arg = process.argv[2];
  let zip;
  if (arg) {
    zip = readFileSync(arg);
    console.log(`Läser ${arg}`);
  } else {
    console.log(`Hämtar ${ZIP_URL}`);
    const res = await fetch(ZIP_URL);
    if (!res.ok) throw new Error(`Kunde inte hämta testcertifikatet (HTTP ${res.status}). Ladda ner det från developers.bankid.com och kör igen med sökvägen till zip-filen.`);
    zip = Buffer.from(await res.arrayBuffer());
  }
  const files = unzip(zip);
  const pemName = [...files.keys()].find((n) => /\.pem$/i.test(n) && !/legacy/i.test(n));
  if (!pemName) throw new Error(`Hittade ingen .pem-fil i zip-filen (innehåll: ${[...files.keys()].join(", ")})`);
  const { cert, key } = splitPem(files.get(pemName).toString("utf8"));

  const out = resolve(root, "apps/api/.bankid");
  mkdirSync(out, { recursive: true });
  writeFileSync(resolve(out, "test-client.crt.pem"), cert);
  writeFileSync(resolve(out, "test-client.key.pem"), key, { mode: 0o600 });

  const c = new X509Certificate(cert);
  const ca = new X509Certificate(readFileSync(resolve(here, "certs/test-root-ca.pem")));
  console.log(`\nKlientcertifikat (${basename(pemName)}):`);
  console.log(`  ${c.subject.replace(/\n/g, ", ")}`);
  console.log(`  utfärdat av ${c.issuer.replace(/\n/g, ", ")}`);
  console.log(`  giltigt till ${c.validTo}`);
  console.log(`\nBankID:s rot-CA för testmiljön (tools/bankid/certs/test-root-ca.pem):`);
  console.log(`  ${ca.subject.replace(/\n/g, ", ")}`);
  console.log(`  SHA-256 ${ca.fingerprint256}`);
  console.log(`  Jämför gärna med "Issuer of test certificate" på developers.bankid.com > Environments.`);
  console.log(`\nSparat i ${out}\nNästa steg: npm run bankid:relay -w @aa/api`);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error(String(e?.message ?? e));
    process.exit(1);
  });
}
