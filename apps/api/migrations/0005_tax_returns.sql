-- Deklarationsuppgifter per räkenskapsår (NE-bilagans skattemässiga justeringar
-- och uppgifter till SRU-filen). Detta är inte bokföring och får ändras; varje
-- ändring loggas i audit_log.
CREATE TABLE tax_returns (
  fiscal_year_id TEXT PRIMARY KEY REFERENCES fiscal_years(id),
  company_id     TEXT NOT NULL REFERENCES companies(id),
  form           TEXT NOT NULL DEFAULT 'NE',
  inputs         TEXT NOT NULL DEFAULT '{}',   -- JSON {R13: 0, ...} i hela kronor
  contact        TEXT NOT NULL DEFAULT '{}',   -- JSON {name, address, postalCode, city}
  updated_by     TEXT REFERENCES users(id),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
