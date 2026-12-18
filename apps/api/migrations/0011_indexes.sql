-- Index för att hitta annulleringen av en verifikation. Utan det läste frågan
-- "är verifikationen annullerad?" alla företagets verifikationer för varje
-- verifikation (kvadratiskt antal lästa rader i D1, som har en daglig gräns).
CREATE INDEX vouchers_by_corrects ON vouchers (corrects_voucher_id) WHERE corrects_voucher_id IS NOT NULL;
