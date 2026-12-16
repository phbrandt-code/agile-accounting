-- Underlag i kön som aldrig har bokförts får tas bort (t.ex. samma kvitto uppladdat två gånger).
-- Underlag som är kopplade till en verifikation kan fortfarande aldrig tas bort (BFL 7 kap).
-- Borttagningen loggas i audit_log med filnamn och kontrollsumma.

DROP TRIGGER inbox_no_delete;
CREATE TRIGGER inbox_no_delete BEFORE DELETE ON inbox_items
WHEN OLD.status NOT IN ('open', 'rejected') OR OLD.voucher_id IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'Ett bokfört underlag kan inte tas bort'); END;

DROP TRIGGER attachments_no_delete;
CREATE TRIGGER attachments_no_delete BEFORE DELETE ON attachments
WHEN OLD.voucher_id IS NOT NULL OR EXISTS (SELECT 1 FROM inbox_items i WHERE i.attachment_id = OLD.id)
BEGIN SELECT RAISE(ABORT, 'Underlag kan inte tas bort'); END;
