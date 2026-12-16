import { Hono, type MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { bankIdAuth, bankIdCancel, bankIdCollect, BankIdError, hintMessage, qrData } from "./bankid";
import type { AppEnv, Env, User } from "./env";
import { audit, newId, randomToken, sha256Hex } from "./util";

const COOKIE = "aa_session";
const SESSION_HOURS = 12;

export const auth = new Hono<AppEnv>();

auth.post("/bankid/start", async (c) => {
  const ip = c.req.header("CF-Connecting-IP") ?? "127.0.0.1";
  try {
    const r = await bankIdAuth(c.env, ip);
    await c.env.DB.prepare("INSERT INTO bankid_orders (order_ref, qr_start_token, qr_start_secret, started_at_ms) VALUES (?, ?, ?, ?)")
      .bind(r.orderRef, r.qrStartToken, r.qrStartSecret, Date.now())
      .run();
    return c.json({ orderRef: r.orderRef, autoStartToken: r.autoStartToken, mode: c.env.BANKID_MODE });
  } catch (e) {
    return bankIdFailure(c, e);
  }
});

auth.get("/bankid/qr/:orderRef", async (c) => {
  const o = await c.env.DB.prepare("SELECT qr_start_token, qr_start_secret, started_at_ms FROM bankid_orders WHERE order_ref = ? AND status = 'pending'")
    .bind(c.req.param("orderRef"))
    .first<{ qr_start_token: string; qr_start_secret: string; started_at_ms: number }>();
  if (!o) return c.json({ error: "Okänd eller avslutad inloggning" }, 404);
  return c.json({ qr: await qrData(o.qr_start_token, o.qr_start_secret, o.started_at_ms) });
});

auth.post("/bankid/collect", async (c) => {
  const { orderRef } = await c.req.json<{ orderRef: string }>();
  const order = await c.env.DB.prepare("SELECT polls, status FROM bankid_orders WHERE order_ref = ?").bind(orderRef).first<{ polls: number; status: string }>();
  if (!order || order.status !== "pending") return c.json({ status: "failed", message: "Okänd eller avslutad inloggning" }, 404);
  await c.env.DB.prepare("UPDATE bankid_orders SET polls = polls + 1 WHERE order_ref = ?").bind(orderRef).run();

  let r;
  try {
    r = await bankIdCollect(c.env, orderRef, order.polls);
  } catch (e) {
    return bankIdFailure(c, e);
  }
  if (r.status === "pending") return c.json({ status: "pending", message: hintMessage("pending", r.hintCode) });

  await c.env.DB.prepare("DELETE FROM bankid_orders WHERE order_ref = ?").bind(orderRef).run();
  if (r.status === "failed") return c.json({ status: "failed", message: hintMessage("failed", r.hintCode) });

  const { personalNumber, name } = r.completionData.user;
  const allowed = c.env.ALLOWED_PERSONAL_NUMBERS.split(",").map((s) => s.trim()).filter(Boolean);
  if (!allowed.includes(personalNumber)) {
    await audit(c.env.DB, { action: "login_denied", details: { name } }).run();
    return c.json({ status: "failed", message: "Du har inte behörighet till den här appen." }, 403);
  }

  let user = await c.env.DB.prepare("SELECT id, personal_number, name FROM users WHERE personal_number = ?").bind(personalNumber).first<User>();
  if (!user) {
    user = { id: newId(), personal_number: personalNumber, name };
    await c.env.DB.prepare("INSERT INTO users (id, personal_number, name) VALUES (?, ?, ?)").bind(user.id, personalNumber, name).run();
  }
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_HOURS * 3600_000).toISOString();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await sha256Hex(token), user.id, expires),
    audit(c.env.DB, { userId: user.id, action: "login", details: { method: "bankid", mode: c.env.BANKID_MODE, accessEmail: c.get("accessEmail") ?? null } }),
  ]);
  setCookie(c, COOKIE, token, { httpOnly: true, secure: new URL(c.req.url).protocol === "https:", sameSite: "Lax", path: "/", maxAge: SESSION_HOURS * 3600 });
  return c.json({ status: "complete", user: { id: user.id, name: user.name } });
});

auth.post("/bankid/cancel", async (c) => {
  const { orderRef } = await c.req.json<{ orderRef: string }>();
  await bankIdCancel(c.env, orderRef).catch(() => undefined);
  await c.env.DB.prepare("DELETE FROM bankid_orders WHERE order_ref = ?").bind(orderRef).run();
  return c.json({ ok: true });
});

auth.post("/logout", async (c) => {
  const token = getCookie(c, COOKIE);
  if (token) await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
  deleteCookie(c, COOKIE, { path: "/" });
  return c.json({ ok: true });
});

auth.get("/me", async (c) => {
  const user = await currentUser(c.env, getCookie(c, COOKIE));
  return user ? c.json({ id: user.id, name: user.name }) : c.json({ error: "Inte inloggad" }, 401);
});

async function currentUser(env: Env, token: string | undefined): Promise<User | null> {
  if (!token) return null;
  return env.DB.prepare(
    `SELECT u.id, u.personal_number, u.name FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<User>();
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await currentUser(c.env, getCookie(c, COOKIE));
  if (!user) return c.json({ error: "Inte inloggad" }, 401);
  c.set("user", user);
  await next();
};

function bankIdFailure(c: { json: (b: unknown, s: 502) => Response }, e: unknown) {
  const err = e instanceof BankIdError ? e : new BankIdError(500, "internal", String(e));
  console.error(err.message);
  const message = failureMessage(err.errorCode);
  return c.json({ status: "failed", message, errorCode: err.errorCode }, 502);
}

function failureMessage(errorCode: string): string {
  switch (errorCode) {
    case "alreadyInProgress":
      return "En inloggning pågår redan för det här personnumret. Försök igen.";
    case "serverNotTrusted":
      return "Cloudflare godtar inte BankID:s servercertifikat. Använd BankID-reläet (se README, BankID).";
    case "noCertificate":
      return "Klientcertifikatet för BankID saknas på servern (se README, BankID).";
    case "relayUnauthorized":
      return "BankID-reläet nekade anropet: fel BANKID_RELAY_SECRET.";
    case "unreachable":
      return "Det gick inte att nå BankID. Kör BankID-reläet? (se README, BankID)";
    default:
      return "Det gick inte att kontakta BankID. Försök igen.";
  }
}
