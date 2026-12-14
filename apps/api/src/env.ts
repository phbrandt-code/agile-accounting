export interface Env {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  BANKID_CERT?: Fetcher;
  BANKID_MODE: "mock" | "test" | "prod";
  BANKID_API_URL: string;
  ALLOWED_PERSONAL_NUMBERS: string;
  MOCK_PERSONAL_NUMBER: string;
  MOCK_NAME: string;
}

export interface User {
  id: string;
  personal_number: string;
  name: string;
}

export type AppEnv = { Bindings: Env; Variables: { user: User } };
