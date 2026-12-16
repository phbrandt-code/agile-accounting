import { Hono, type Context } from "hono";
import type { AppEnv } from "./env";
import { audit, newId, sha256Hex } from "./util";

export const attachments = new Hono<AppEnv>();

const MAX_BYTES = 25 * 1024 * 1024;

const TYPES: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  tif: "image/tiff",
  tiff: "image/tiff",
};

export const contentTypeFor = (name: string) => TYPES[name.split(".").pop()?.toLowerCase() ?? ""];

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** Kontrollerar att filens innehåll är den typ som filändelsen säger (de första byten, "magiska tal"). */
export function contentMatches(type: string, b: Uint8Array): boolean {
  switch (type) {
    case "application/pdf":
      // %PDF ska komma tidigt, men vissa program lägger skräp före.
      return ascii(b, 0, Math.min(b.length, 1024)).includes("%PDF-");
    case "image/jpeg":
      return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "image/png":
      return ascii(b, 0, 8) === "\x89PNG\r\n\x1a\n";
    case "image/gif":
      return ascii(b, 0, 4) === "GIF8";
    case "image/webp":
      return ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP";
    case "image/tiff":
      return ascii(b, 0, 4) === "II*\x00" || ascii(b, 0, 4) === "MM\x00*";
    case "image/heic":
    case "image/heif":
      return ascii(b, 4, 8) === "ftyp";
    default:
      return false;
  }
}

/** "V12.pdf", "V12_2.jpg", "v 12 (1).png" -> { series: "V", number: 12 } */
export function voucherRefFromName(name: string): { series: string; number: number } | null {
  const base = name.split(/[\\/]/).pop() ?? name;
  const m = /^([A-Za-zÅÄÖåäö]{1,3})\s*(\d+)(?:\D.*)?\.[A-Za-z0-9]+$/.exec(base);
  return m ? { series: m[1]!.toUpperCase(), number: Number(m[2]) } : null;
}

async function member(c: Context<AppEnv>, cid: string) {
  return c.env.DB.prepare("SELECT role FROM memberships WHERE user_id = ? AND company_id = ?").bind(c.get("user").id, cid).first<{ role: string }>();
}

/** Sparar filen i R2 och kopplar den till verifikationen. Samma fil två gånger på samma verifikation ignoreras. */
export async function store(c: Context<AppEnv>, cid: string, voucherId: string | null, name: string, bytes: Uint8Array) {
  const type = contentTypeFor(name);
  if (!type) return { ok: false as const, status: 415, message: `Filtypen stöds inte: ${name}` };
  if (bytes.length === 0) return { ok: false as const, status: 400, message: "Tom fil" };
  if (bytes.length > MAX_BYTES) return { ok: false as const, status: 413, message: "Filen är större än 25 MB" };
  if (!contentMatches(type, bytes)) return { ok: false as const, status: 415, message: `Innehållet i ${name} stämmer inte med filändelsen` };
  const sha = await sha256Hex(bytes);
  const dup = await c.env.DB.prepare("SELECT id FROM attachments WHERE company_id = ? AND voucher_id IS ? AND sha256 = ?")
    .bind(cid, voucherId, sha)
    .first<{ id: string }>();
  if (dup) return { ok: true as const, id: dup.id, duplicate: true };
  const id = newId();
  const safe = name.replace(/[^\w.\-åäöÅÄÖ ()]/g, "_");
  const key = `companies/${cid}/attachments/${id}/${safe}`;
  await c.env.FILES.put(key, bytes, { httpMetadata: { contentType: type }, customMetadata: { sha256: sha } });
  const user = c.get("user");
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        "INSERT INTO attachments (id, company_id, voucher_id, file_name, content_type, size_bytes, sha256, r2_key, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, cid, voucherId, name, type, bytes.length, sha, key, user.id),
      audit(c.env.DB, { companyId: cid, userId: user.id, action: "attachment_upload", entity: "attachment", entityId: id, details: { name, sha256: sha, voucherId } }),
    ]);
  } catch (e) {
    await c.env.FILES.delete(key);
    throw e;
  }
  return { ok: true as const, id, duplicate: false };
}

/** Ladda upp underlag till en bestämd verifikation. Body = filen, ?name=filnamn. */
attachments.post("/:cid/vouchers/:vid/attachments", async (c) => {
  const { cid, vid } = c.req.param();
  const m = await member(c, cid);
  if (!m || m.role === "viewer") return c.json({ ok: false, message: "Saknar behörighet" }, 404);
  const v = await c.env.DB.prepare("SELECT id FROM vouchers WHERE id = ? AND company_id = ?").bind(vid, cid).first();
  if (!v) return c.json({ ok: false, message: "Verifikationen finns inte" }, 404);
  const r = await store(c, cid, vid, c.req.query("name") ?? "underlag", new Uint8Array(await c.req.arrayBuffer()));
  return r.ok ? c.json(r) : c.json(r, r.status as 400);
});

/**
 * Ladda upp underlag till ett räkenskapsår. Filnamnet avgör verifikationen (V12.pdf -> V12).
 * Används för att läsa in exporterade kvittomappar.
 */
attachments.post("/:cid/years/:yid/attachments", async (c) => {
  const { cid, yid } = c.req.param();
  const m = await member(c, cid);
  if (!m || m.role === "viewer") return c.json({ ok: false, message: "Saknar behörighet" }, 404);
  const name = c.req.query("name") ?? "";
  const ref = voucherRefFromName(name);
  if (!ref) return c.json({ ok: false, message: `Filnamnet ${name} anger ingen verifikation (till exempel V12.pdf)` }, 422);
  const v = await c.env.DB.prepare("SELECT id FROM vouchers WHERE fiscal_year_id = ? AND company_id = ? AND series = ? AND number = ?")
    .bind(yid, cid, ref.series, ref.number)
    .first<{ id: string }>();
  if (!v) return c.json({ ok: false, message: `Verifikation ${ref.series}${ref.number} finns inte i året` }, 404);
  const r = await store(c, cid, v.id, name, new Uint8Array(await c.req.arrayBuffer()));
  return r.ok ? c.json({ ...r, voucher: `${ref.series}${ref.number}` }) : c.json(r, r.status as 400);
});

/** Öppna ett underlag i webbläsaren. */
attachments.get("/:cid/attachments/:aid", async (c) => {
  const { cid, aid } = c.req.param();
  if (!(await member(c, cid))) return c.json({ error: "Finns inte" }, 404);
  const a = await c.env.DB.prepare("SELECT file_name, content_type, r2_key FROM attachments WHERE id = ? AND company_id = ?")
    .bind(aid, cid)
    .first<{ file_name: string; content_type: string; r2_key: string }>();
  if (!a) return c.json({ error: "Finns inte" }, 404);
  const obj = await c.env.FILES.get(a.r2_key);
  if (!obj) return c.json({ error: "Filen saknas i lagringen" }, 500);
  return new Response(obj.body, {
    headers: {
      "Content-Type": a.content_type,
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(a.file_name)}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'",
      "X-Frame-Options": "SAMEORIGIN",
    },
  });
});
