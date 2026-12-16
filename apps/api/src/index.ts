import { Hono } from "hono";
import { requireAccess } from "./access";
import { sameOriginOnly, securityHeaders } from "./security";
import { auth, requireUser } from "./auth";
import { bankIdTransport } from "./bankid";
import { attachments } from "./attachments";
import { bank } from "./bank";
import { bookkeeping } from "./bookkeeping";
import { closing } from "./closing";
import { companies } from "./companies";
import { inbox } from "./inbox";
import { opening } from "./opening";
import { vat } from "./vat";
import type { AppEnv } from "./env";

const app = new Hono<AppEnv>();

app.use("*", securityHeaders);
// Allt, även webbsidorna, går genom kontrollen av Cloudflare Access.
app.use("*", requireAccess);

app.use("/api/*", sameOriginOnly);
app.use("/api/*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});

app.get("/api/health", (c) =>
  c.json({ ok: true, bankid: c.env.BANKID_MODE, bankidTransport: c.env.BANKID_MODE === "mock" ? null : bankIdTransport(c.env), ai: !!c.env.ANTHROPIC_API_KEY }),
);
app.route("/api/auth", auth);
app.use("/api/companies/*", requireUser);
app.use("/api/companies", requireUser);
app.route("/api/companies", companies);
app.route("/api/companies", attachments);
app.route("/api/companies", bookkeeping);
app.route("/api/companies", inbox);
app.route("/api/companies", vat);
app.route("/api/companies", closing);
app.route("/api/companies", opening);
app.route("/api/companies", bank);

app.notFound((c) => (c.req.path.startsWith("/api/") ? c.json({ error: "Finns inte" }, 404) : c.env.ASSETS.fetch(c.req.raw)));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Internt fel" }, 500);
});

export default app;
