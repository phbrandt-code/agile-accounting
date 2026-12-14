-- Underlag (kvitton, fakturor) kopplade till verifikationer.
-- Filen sparas i R2. Ett underlag kan aldrig tas bort eller ändras (BFL 7 kap, arkivering).
CREATE TABLE attachments (
  id           TEXT PRIMARY KEY,
  company_id   TEXT NOT NULL REFERENCES companies(id),
  voucher_id   TEXT REFERENCES vouchers(id),        -- NULL = ännu inte kopplat
  file_name    TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  r2_key       TEXT NOT NULL,
  uploaded_by  TEXT NOT NULL REFERENCES users(id),
  uploaded_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX attachments_by_voucher ON attachments (voucher_id);
CREATE UNIQUE INDEX attachments_unique_file ON attachments (company_id, voucher_id, sha256);

CREATE TRIGGER attachments_no_delete BEFORE DELETE ON attachments
BEGIN SELECT RAISE(ABORT, 'Underlag kan inte tas bort'); END;
-- Bara kopplingen till verifikation får sättas, och bara från tom.
CREATE TRIGGER attachments_no_update BEFORE UPDATE ON attachments
WHEN OLD.voucher_id IS NOT NULL OR NEW.id <> OLD.id OR NEW.sha256 <> OLD.sha256 OR NEW.r2_key <> OLD.r2_key OR NEW.company_id <> OLD.company_id
BEGIN SELECT RAISE(ABORT, 'Underlag kan inte ändras'); END;
