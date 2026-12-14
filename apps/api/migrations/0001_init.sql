-- AgileAccounting, grundschema.
-- Alla belopp i öre (INTEGER). Alla datum som 'YYYY-MM-DD'.
-- Varje rad med bokföringsdata bär company_id, så att flera företag och
-- användare kan finnas i samma databas. Åtkomst kontrolleras via memberships.

CREATE TABLE users (
  id              TEXT PRIMARY KEY,
  personal_number TEXT NOT NULL UNIQUE,          -- från BankID
  name            TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,                   -- SHA-256 av cookie-värdet
  user_id    TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE companies (
  id         TEXT PRIMARY KEY,
  org_nr     TEXT NOT NULL,
  name       TEXT NOT NULL,
  form       TEXT NOT NULL DEFAULT 'EF',          -- EF = enskild firma, AB = aktiebolag
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE memberships (
  user_id    TEXT NOT NULL REFERENCES users(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  role       TEXT NOT NULL CHECK (role IN ('owner', 'accountant', 'viewer')),
  PRIMARY KEY (user_id, company_id)
);

CREATE TABLE fiscal_years (
  id         TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  start_date TEXT NOT NULL,
  end_date   TEXT NOT NULL,
  locked_at  TEXT,                                -- satt = året är stängt
  UNIQUE (company_id, start_date)
);

CREATE TABLE accounts (
  company_id TEXT NOT NULL REFERENCES companies(id),
  number     TEXT NOT NULL,
  name       TEXT NOT NULL,
  sru        TEXT,
  PRIMARY KEY (company_id, number)
);

-- Ingående balanser per år (från SIE #IB eller från föregående års UB).
CREATE TABLE opening_balances (
  fiscal_year_id TEXT NOT NULL REFERENCES fiscal_years(id),
  account        TEXT NOT NULL,
  amount_ore     INTEGER NOT NULL,
  PRIMARY KEY (fiscal_year_id, account)
);

CREATE TABLE imports (
  id             TEXT PRIMARY KEY,
  company_id     TEXT NOT NULL REFERENCES companies(id),
  fiscal_year_id TEXT REFERENCES fiscal_years(id),
  user_id        TEXT NOT NULL REFERENCES users(id),
  file_name      TEXT NOT NULL,
  sha256         TEXT NOT NULL,
  r2_key         TEXT NOT NULL,                   -- originalfilen sparas i R2
  sie_type       INTEGER,
  program        TEXT,
  report_json    TEXT NOT NULL,
  imported_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE vouchers (
  id                   TEXT PRIMARY KEY,
  company_id           TEXT NOT NULL REFERENCES companies(id),
  fiscal_year_id       TEXT NOT NULL REFERENCES fiscal_years(id),
  series               TEXT NOT NULL,
  number               INTEGER NOT NULL,
  date                 TEXT NOT NULL,
  text                 TEXT NOT NULL,
  registered_at        TEXT NOT NULL,
  source               TEXT NOT NULL CHECK (source IN ('manual', 'sie', 'suggestion')),
  import_id            TEXT REFERENCES imports(id),
  corrects_voucher_id  TEXT REFERENCES vouchers(id), -- rättelse av annan verifikation
  created_by           TEXT NOT NULL REFERENCES users(id),
  UNIQUE (fiscal_year_id, series, number)
);
CREATE INDEX vouchers_by_date ON vouchers (fiscal_year_id, date);

CREATE TABLE voucher_rows (
  voucher_id  TEXT NOT NULL REFERENCES vouchers(id),
  row_no      INTEGER NOT NULL,
  account     TEXT NOT NULL,
  amount_ore  INTEGER NOT NULL,
  text        TEXT,
  quantity    REAL,
  objects     TEXT,                               -- JSON [[dim,obj],...]
  PRIMARY KEY (voucher_id, row_no)
);
CREATE INDEX voucher_rows_by_account ON voucher_rows (account);

-- Behandlingshistorik. Får bara läggas till i.
CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id TEXT,
  user_id    TEXT,
  at         TEXT NOT NULL DEFAULT (datetime('now')),
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  details    TEXT
);

-- Bokförda verifikationer kan aldrig ändras eller tas bort (BFL 5 kap).
-- Fel rättas med en ny verifikation.
CREATE TRIGGER vouchers_no_update BEFORE UPDATE ON vouchers
BEGIN SELECT RAISE(ABORT, 'Bokförd verifikation kan inte ändras'); END;
CREATE TRIGGER vouchers_no_delete BEFORE DELETE ON vouchers
BEGIN SELECT RAISE(ABORT, 'Bokförd verifikation kan inte tas bort'); END;
CREATE TRIGGER voucher_rows_no_update BEFORE UPDATE ON voucher_rows
BEGIN SELECT RAISE(ABORT, 'Verifikationsrad kan inte ändras'); END;
CREATE TRIGGER voucher_rows_no_delete BEFORE DELETE ON voucher_rows
BEGIN SELECT RAISE(ABORT, 'Verifikationsrad kan inte tas bort'); END;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'Behandlingshistoriken kan inte ändras'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'Behandlingshistoriken kan inte tas bort'); END;
-- Inga nya verifikationer i ett låst år.
CREATE TRIGGER vouchers_locked_year BEFORE INSERT ON vouchers
WHEN (SELECT locked_at FROM fiscal_years WHERE id = NEW.fiscal_year_id) IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'Räkenskapsåret är låst'); END;
