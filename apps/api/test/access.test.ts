import { describe, expect, it } from "vitest";
import { resetAccessKeyCache, verifyAccessJwt } from "../src/access";

const team = "https://test-team.cloudflareaccess.com";
const enc = (o: unknown) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function setup() {
  resetAccessKeyCache();
  const kid = crypto.randomUUID();
  const kp = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", kp.publicKey)) as JsonWebKey;
  const fetcher = (async () => new Response(JSON.stringify({ keys: [{ kid, kty: "RSA", n: jwk.n, e: jwk.e }] }))) as unknown as typeof fetch;
  const sign = async (claims: object) => {
    const data = `${enc({ alg: "RS256", kid })}.${enc(claims)}`;
    const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(data)));
    return `${data}.${btoa(String.fromCharCode(...sig)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
  };
  return { fetcher, sign };
}

describe("Cloudflare Access-token", () => {
  it("hämtar inte nycklarna igen för varje okänt nyckel-id", async () => {
    const { sign } = await setup();
    let fetches = 0;
    const fetcher = (async () => (fetches++, new Response(JSON.stringify({ keys: [] })))) as unknown as typeof fetch;
    const t = await sign({ aud: ["aud1"], iss: team, exp: Math.floor(Date.now() / 1000) + 600 });
    for (let i = 0; i < 3; i++) await expect(verifyAccessJwt(t, team, "aud1", fetcher)).rejects.toThrow("Okänd nyckel");
    expect(fetches).toBe(1);
  });
  const exp = Math.floor(Date.now() / 1000) + 600;
  it("godtar en giltig token", async () => {
    const { fetcher, sign } = await setup();
    const t = await sign({ aud: ["aud1"], iss: team, exp, email: "per@example.com" });
    expect(await verifyAccessJwt(t, team, "aud1", fetcher)).toBe("per@example.com");
  });
  it("nekar fel publik, fel utfärdare, utgången token och ändrad token", async () => {
    const { fetcher, sign } = await setup();
    await expect(verifyAccessJwt(await sign({ aud: ["annan"], iss: team, exp }), team, "aud1", fetcher)).rejects.toThrow("AUD");
    await expect(verifyAccessJwt(await sign({ aud: ["aud1"], iss: "https://x.cloudflareaccess.com", exp }), team, "aud1", fetcher)).rejects.toThrow("utfärdare");
    await expect(verifyAccessJwt(await sign({ aud: ["aud1"], iss: team, exp: 1000 }), team, "aud1", fetcher)).rejects.toThrow("gått ut");
    const t = await sign({ aud: ["aud1"], iss: team, exp });
    const [h, , s] = t.split(".");
    await expect(verifyAccessJwt(`${h}.${enc({ aud: ["aud1"], iss: team, exp: exp + 9999 })}.${s}`, team, "aud1", fetcher)).rejects.toThrow("signatur");
  });
});
