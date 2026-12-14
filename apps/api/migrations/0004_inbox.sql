-- Kö med underlag som väntar på att bokföras (kvitton, fakturor från mobilkamera eller uppladdning).
-- Filen ligger i attachments (voucher_id NULL tills den bokförs) och kan aldrig tas bort.
-- Raden här är arbetsdata: tolkade uppgifter, förslag och status.
CREATE TABLE inbox_items (
  id             TEXT PRIMARY KEY,
  company_id     TEXT NOT NULL REFERENCES companies(id),
  attachment_id  TEXT NOT NULL UNIQUE REFERENCES attachments(id),
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'posted', 'linked', 'rejected')),
  -- Tolkning: pending = väntar, running = pågår (interpreted_at = start), done = klar, failed = misslyckades, skipped = ingen AI (fyll i själv)
  interpret_status TEXT NOT NULL DEFAULT 'pending' CHECK (interpret_status IN ('pending', 'running', 'done', 'failed', 'skipped')),
  interpret_error  TEXT,
  interpreted_at   TEXT,
  -- Tolkade (och senare granskade) uppgifter
  doc_type       TEXT,
  doc_date       TEXT,
  supplier       TEXT,
  invoice_no     TEXT,
  description    TEXT,
  currency       TEXT,
  total_ore      INTEGER,
  vat_ore        INTEGER,
  -- Hela svaret från tolkningen med konteringsförslag, som JSON
  interpretation TEXT,
  voucher_id     TEXT REFERENCES vouchers(id),
  reject_reason  TEXT,
  created_by     TEXT NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX inbox_by_company ON inbox_items (company_id, status, doc_date);

CREATE TRIGGER inbox_no_delete BEFORE DELETE ON inbox_items
BEGIN SELECT RAISE(ABORT, 'Underlag i kön kan inte tas bort, bara avvisas'); END;
-- När underlaget är bokfört eller kopplat är raden låst.
CREATE TRIGGER inbox_locked_when_done BEFORE UPDATE ON inbox_items
WHEN OLD.status IN ('posted', 'linked')
BEGIN SELECT RAISE(ABORT, 'Underlaget är redan bokfört'); END;
