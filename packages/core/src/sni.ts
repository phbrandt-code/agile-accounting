/**
 * Leverantörens bransch (SNI-kod) från SCB:s företagsregister, som stöd när historiken saknas.
 * SNI-koden säger vilken sorts företag säljaren är (restaurang, IT-konsult, försäkringsbolag …)
 * och pekar därmed ut troliga händelsemallar.
 */

/**
 * Organisationsnummer till SCB:s PeOrgNr (12 siffror, "16" + organisationsnumret).
 * Bara juridiska personer (tredje siffran 2 eller högre). Personnummer (enskild firma) skickas aldrig till SCB.
 */
export function peOrgNr(orgnr: string | null | undefined): string | null {
  if (!orgnr) return null;
  let d = orgnr.replace(/^SE/i, "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("16")) d = d.slice(2);
  else if (d.length === 12 && d.endsWith("01") && orgnr.toUpperCase().startsWith("SE")) d = d.slice(0, 10); // momsnummer SE5560000000 01
  if (d.length !== 10 || Number(d[2]) < 2) return null;
  return `16${d}`;
}

export interface ScbCompany {
  name: string | null;
  /** SNI-koder, huvudnäringsgren först. */
  sni: string[];
}

/**
 * Läser namn och SNI-koder ur svaret från SCB. Tål både det nya API:ets JSON (naringsgrenar[].naringsgren)
 * och de äldre variabelnamnen (Bransch1–5, Företagsnamn).
 */
export function parseScbCompany(json: unknown): ScbCompany | null {
  const root = Array.isArray(json) ? json[0] : json;
  if (!root || typeof root !== "object") return null;
  const o = root as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const k of Object.keys(o)) if (keys.includes(k.toLowerCase()) && typeof o[k] === "string" && (o[k] as string).trim()) return (o[k] as string).trim();
    return null;
  };
  const name = pick("foretagsnamn", "företagsnamn", "namn", "firma", "name");
  const sni: { code: string; rank: number }[] = [];
  const list = Object.entries(o).find(([k]) => /^n[aä]ringsgren(ar)?$/i.test(k))?.[1];
  if (Array.isArray(list)) {
    list.forEach((x, i) => {
      if (typeof x === "string") sni.push({ code: x, rank: i });
      else if (x && typeof x === "object") {
        const r = x as Record<string, unknown>;
        const code = r.naringsgren ?? r.kod ?? r.code ?? r.sni;
        if (code != null) sni.push({ code: String(code), rank: Number(r.rangordning ?? r.rank ?? i + 1) });
      }
    });
  }
  for (const [k, v] of Object.entries(o)) {
    const m = /^bransch_?([1-5])(?:kod)?$/i.exec(k);
    if (m && v != null && String(v).trim()) sni.push({ code: String(v), rank: Number(m[1]) });
  }
  const codes = sni
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.code.replace(/\D/g, ""))
    .filter((c, i, a) => c.length >= 2 && a.indexOf(c) === i);
  if (!name && !codes.length) return null;
  return { name, sni: codes };
}

/** Branscher (SNI-prefix) som brukar höra till vissa händelsemallar. Längsta prefix gäller. */
const SNI_HINTS: { prefix: string; text: string; templates: string[] }[] = [
  { prefix: "4711", text: "Livsmedelsbutik", templates: ["livsmedel_representation", "livsmedel_privat"] },
  { prefix: "473", text: "Drivmedelsstation", templates: ["drivmedel"] },
  { prefix: "47", text: "Detaljhandel", templates: [] },
  { prefix: "35", text: "El, gas och värme", templates: ["el"] },
  { prefix: "41", text: "Byggverksamhet", templates: ["byggtjanst"] },
  { prefix: "42", text: "Anläggningsarbeten", templates: ["byggtjanst"] },
  { prefix: "43", text: "Specialiserad byggverksamhet", templates: ["byggtjanst"] },
  { prefix: "4932", text: "Taxi", templates: ["taxi"] },
  { prefix: "49", text: "Landtransport", templates: ["resa_biljett"] },
  { prefix: "51", text: "Flygtransport", templates: ["resa_biljett"] },
  { prefix: "5221", text: "Stödtjänster till landtransport (bl.a. parkering)", templates: ["parkering"] },
  { prefix: "53", text: "Post- och kurirverksamhet", templates: ["porto", "frakt"] },
  { prefix: "55", text: "Hotell och logi", templates: ["hotell_sverige"] },
  { prefix: "56", text: "Restaurang och servering", templates: ["representation_maltid", "representation_enkel"] },
  { prefix: "582", text: "Utgivning av programvara", templates: ["programvara"] },
  { prefix: "58", text: "Förlag", templates: ["facklitteratur"] },
  { prefix: "61", text: "Telekommunikation", templates: ["mobiltelefoni", "bredband"] },
  { prefix: "62", text: "Dataprogrammering och IT-konsulter", templates: ["it_tjanster", "programvara"] },
  { prefix: "63", text: "Datalagring, drift och informationstjänster", templates: ["it_tjanster"] },
  { prefix: "64", text: "Bank och finans", templates: ["bankavgift"] },
  { prefix: "65", text: "Försäkring", templates: ["forsakring"] },
  { prefix: "68", text: "Fastighetsverksamhet", templates: ["lokalhyra"] },
  { prefix: "691", text: "Juridisk verksamhet", templates: ["konsult"] },
  { prefix: "692", text: "Redovisning och revision", templates: ["redovisning"] },
  { prefix: "70", text: "Konsulter inom företagsledning", templates: ["konsult"] },
  { prefix: "73", text: "Reklam och marknadsundersökning", templates: ["reklam"] },
  { prefix: "85", text: "Utbildning", templates: ["utbildning"] },
  { prefix: "94", text: "Intresseorganisationer", templates: ["medlemsavgift"] },
];

export interface SniHint {
  code: string;
  text: string;
  templates: string[];
}

/** Bransch och troliga mallar för en SNI-kod, eller null om koden inte finns i tabellen. */
export function sniHint(code: string | null | undefined): SniHint | null {
  if (!code) return null;
  const hit = SNI_HINTS.filter((h) => code.startsWith(h.prefix)).sort((a, b) => b.prefix.length - a.prefix.length)[0];
  return hit ? { code, text: hit.text, templates: hit.templates } : { code, text: `SNI ${code}`, templates: [] };
}
