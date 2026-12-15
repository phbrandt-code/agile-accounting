-- Bankimport: kontoutdrag som lästs in och deras poster.
-- Originalfilen sparas i R2. Posterna stäms av mot bokföringen: kopplas till en befintlig
-- verifikation (matched), bokförs som ny verifikation (posted) eller markeras som hanterade (ignored).

CREATE TABLE bank_imports (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id),
  account       TEXT NOT NULL,              -- bokföringskonto, t.ex. 1930
  file_name     TEXT NOT NULL,
  sha256        TEXT NOT NULL,
  r2_key        TEXT NOT NULL,
  format        TEXT NOT NULL,              -- camt053, csv, html, xlsx
  bank_account  TEXT,                       -- kontonummer/IBAN enligt filen
  period_from   TEXT,
  period_to     TEXT,
  opening_ore   INTEGER,                    -- saldo enligt banken före första posten
  closing_ore   INTEGER,                    -- saldo enligt banken efter sista posten
  tx_count      INTEGER NOT NULL,
  new_count     INTEGER NOT NULL,
  created_by    TEXT NOT NULL REFERENCES users(id),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX bank_imports_by_company ON bank_imports (company_id, account, created_at);

CREATE TABLE bank_transactions (
  id            TEXT PRIMARY KEY,
  company_id    TEXT NOT NULL REFERENCES companies(id),
  import_id     TEXT NOT NULL REFERENCES bank_imports(id),
  account       TEXT NOT NULL,
  fingerprint   TEXT NOT NULL,              -- känner igen samma post i överlappande filer
  date          TEXT NOT NULL,              -- bokföringsdag på banken
  tx_date       TEXT,                       -- transaktionsdag, om annan
  text          TEXT NOT NULL,
  reference     TEXT,
  amount_ore    INTEGER NOT NULL,           -- insättning positivt, uttag negativt
  balance_ore   INTEGER,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'matched', 'posted', 'ignored')),
  voucher_id    TEXT REFERENCES vouchers(id),
  note          TEXT,                       -- varför posten markerades som hanterad
  suggestion    TEXT,                       -- förslag från Claude, JSON
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (company_id, account, fingerprint)
);
CREATE INDEX bank_tx_by_status ON bank_transactions (company_id, account, status, date);
-- En verifikation kan bara stämmas av mot en bankpost.
CREATE UNIQUE INDEX bank_tx_voucher ON bank_transactions (voucher_id) WHERE voucher_id IS NOT NULL;

CREATE TRIGGER bank_tx_no_delete BEFORE DELETE ON bank_transactions
BEGIN SELECT RAISE(ABORT, 'Bankposter kan inte tas bort'); END;
CREATE TRIGGER bank_imports_no_delete BEFORE DELETE ON bank_imports
BEGIN SELECT RAISE(ABORT, 'Inlästa kontoutdrag kan inte tas bort'); END;
-- En post som redan är avstämd kan inte avstämmas igen (skyddar mot dubbel bokföring vid samtidiga klick).
CREATE TRIGGER bank_tx_once BEFORE UPDATE OF status ON bank_transactions
WHEN OLD.status <> 'open' AND NEW.status <> 'open'
BEGIN SELECT RAISE(ABORT, 'Bankposten är redan hanterad'); END;
