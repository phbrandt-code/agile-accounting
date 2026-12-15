export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  BANKID_CERT?: Fetcher;
  BANKID_MODE: "mock" | "test" | "prod";
  BANKID_API_URL: string;
  /** Om satt går BankID-anropen via reläet (tools/bankid-relay), t.ex. http://127.0.0.1:8788. */
  BANKID_RELAY_URL?: string;
  /** Delad hemlighet som reläet kräver i X-Relay-Secret (valfritt lokalt). */
  BANKID_RELAY_SECRET?: string;
  ALLOWED_PERSONAL_NUMBERS: string;
  MOCK_PERSONAL_NUMBER: string;
  MOCK_NAME: string;
  /** Cloudflare Access: teamets adress, t.ex. https://mitt-team.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string;
  /** Cloudflare Access: applikationens Audience (AUD) Tag. */
  ACCESS_AUD?: string;
  /** Egen API-nyckel för Claude (secret). Utan den tolkas underlag inte automatiskt. */
  ANTHROPIC_API_KEY?: string;
  /** Bara för test mot en låtsasserver. */
  ANTHROPIC_BASE_URL?: string;
  /** Personlig API-nyckel till SCB:s företagsregister (secret). Utan den görs inget branschuppslag. */
  SCB_API_KEY?: string;
  /** Bas-URL till SCB:s API, om den behöver ändras (standard https://apiafr.scb.se). */
  SCB_API_URL?: string;
}

export interface User {
  id: string;
  personal_number: string;
  name: string;
}

export type AppEnv = { Bindings: Env; Variables: { user: User } };
