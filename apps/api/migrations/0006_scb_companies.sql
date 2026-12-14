-- Cache för uppslag i SCB:s företagsregister (offentliga uppgifter, delas mellan alla företag i appen).
-- Nyckel = PeOrgNr (16 + organisationsnummer). sni = JSON-lista med SNI-koder, huvudnäringsgren först.
-- found = 0 betyder att SCB inte hade företaget; sådana rader frågas om efter 30 dagar, övriga efter 90.
CREATE TABLE scb_companies (
  pe_org_nr  TEXT PRIMARY KEY,
  found      INTEGER NOT NULL,
  name       TEXT,
  sni        TEXT,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now'))
);
