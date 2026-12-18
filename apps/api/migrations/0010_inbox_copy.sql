-- Ett underlag (samma fil) kan ligga till grund för flera verifikationer, till exempel en pdf med två försäljningar.
-- Varje verifikation får en egen rad i attachments som pekar på samma fil i R2 (samma sha256 och r2_key),
-- och varje bokföring görs från ett eget ärende i kön. copy_of visar vilket underlag kopian gjordes från.
ALTER TABLE inbox_items ADD COLUMN copy_of_attachment TEXT REFERENCES attachments(id);
