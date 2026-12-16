import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "./env";

/**
 * Skydd mot förfalskade anrop (CSRF). Anrop som ändrar data måste komma från appens egna sidor.
 *
 * Kakorna har SameSite=Lax, men alla Workers under samma workers.dev-underdomän räknas som samma
 * "site", så Lax räcker inte. Webbläsaren sätter Sec-Fetch-Site och Origin själv och en sida kan inte
 * ändra dem. Anrop utan någon av dem (curl, tester) kommer inte från en webbläsare och kan inte vara CSRF.
 */
export const sameOriginOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (/^(GET|HEAD|OPTIONS)$/.test(c.req.method)) return next();
  const site = c.req.header("Sec-Fetch-Site");
  const origin = c.req.header("Origin");
  const ok = site ? site === "same-origin" || site === "none" : !origin || origin === new URL(c.req.url).origin;
  if (!ok) return c.json({ error: "Anropet kommer inte från appen" }, 403);
  return next();
};

/** Policy för appens sidor. Underlag (/attachments) sätter en egen, striktare policy. */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // React sätter style-attribut (bredder på fält).
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  // PDF-underlag visas i en iframe från samma ursprung.
  "frame-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Säkerhetsheaders på alla svar. Headers som ett svar redan har (t.ex. underlagens CSP) behålls. */
export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  const set = (name: string, value: string) => {
    if (!c.res.headers.has(name)) c.res.headers.set(name, value);
  };
  // Svar från ASSETS kan ha oföränderliga headers. Skapa då ett nytt svar med samma innehåll.
  try {
    c.res.headers.set("X-Content-Type-Options", "nosniff");
  } catch {
    c.res = new Response(c.res.body, c.res);
    c.res.headers.set("X-Content-Type-Options", "nosniff");
  }
  set("Content-Security-Policy", CSP);
  set("X-Frame-Options", "DENY");
  set("Referrer-Policy", "same-origin");
  set("Permissions-Policy", "camera=(self), microphone=(), geolocation=(), payment=()");
  set("Cross-Origin-Opener-Policy", "same-origin");
  if (new URL(c.req.url).protocol === "https:") set("Strict-Transport-Security", "max-age=31536000");
};
