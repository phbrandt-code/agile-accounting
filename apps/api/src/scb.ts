import { parseScbCompany, peOrgNr, type ScbCompany } from "@aa/core";
import type { Env } from "./env";

/**
 * Uppslag av leverantörens bransch (SNI-kod) i SCB:s företagsregister.
 * Kräver en personlig API-nyckel (SCB_API_KEY, lokalt i apps/api/.dev.vars). Svaren sparas i scb_companies
 * så att samma leverantör bara slås upp en gång per kvartal. Fel stoppar aldrig tolkningen av underlaget.
 */

export const SCB_DEFAULT_URL = "https://apiafr.scb.se";

export type ScbResult = (ScbCompany & { pe_org_nr: string }) | { error: string };

export async function lookupScb(env: Env, orgnr: string | null): Promise<ScbResult | null> {
  const pe = peOrgNr(orgnr);
  // Nyckeln trimmas: `echo nyckel | wrangler secret put` och .dev.vars med citattecken ger lätt ett radslut eller citattecken med i nyckeln.
  const key = (env.SCB_API_KEY ?? "").trim().replace(/^["']|["']$/g, "").trim();
  if (!pe || !key) return null;
  const db = env.DB;
  const cached = await db
    .prepare(
      `SELECT found, name, sni FROM scb_companies WHERE pe_org_nr = ?
       AND fetched_at > datetime('now', CASE WHEN found = 1 THEN '-90 days' ELSE '-30 days' END)`,
    )
    .bind(pe)
    .first<{ found: number; name: string | null; sni: string | null }>();
  if (cached) return cached.found ? { pe_org_nr: pe, name: cached.name, sni: JSON.parse(cached.sni ?? "[]") as string[] } : null;

  const url = `${(env.SCB_API_URL || SCB_DEFAULT_URL).replace(/\/$/, "")}/v1/juridiskaenheter/${pe}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { "X-API-Key": key, Accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  } catch (e) {
    console.error("scb", e);
    return { error: "SCB svarade inte" };
  }
  const save = (found: boolean, c?: ScbCompany) =>
    db
      .prepare("INSERT OR REPLACE INTO scb_companies (pe_org_nr, found, name, sni, fetched_at) VALUES (?, ?, ?, ?, datetime('now'))")
      .bind(pe, found ? 1 : 0, c?.name ?? null, c ? JSON.stringify(c.sni) : null)
      .run();
  if (res.status === 404) {
    await save(false);
    return null;
  }
  if (!res.ok) {
    const detail = await scbErrorDetail(res);
    console.error("scb", res.status, detail);
    if (res.status === 401) return { error: `SCB godtog inte API-nyckeln (SCB_API_KEY, 401)${detail}` };
    if (res.status === 403) return { error: `SCB nekade anropet (403, nyckeln saknar behörighet eller anropet är spärrat)${detail}` };
    if (res.status === 429) return { error: "SCB begränsar antalet anrop just nu (429), försök igen om en stund" };
    return { error: `SCB svarade med fel ${res.status}${detail}` };
  }
  const company = parseScbCompany(await res.json().catch(() => null));
  if (!company) {
    await save(false);
    return null;
  }
  await save(true, company);
  return { pe_org_nr: pe, ...company };
}

/** Kort, ofarlig text ur SCB:s felsvar (t.ex. "title"/"detail" i ProblemDetails), så att orsaken syns i appen. */
async function scbErrorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  let msg = text;
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    msg = [j.title, j.detail, j.message, j.error].filter((v) => typeof v === "string").join(": ");
  } catch {
    if (/<html/i.test(text)) msg = "";
  }
  msg = msg.replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 160);
  return msg ? `: ${msg}` : "";
}
