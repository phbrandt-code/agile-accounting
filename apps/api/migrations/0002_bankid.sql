-- Pågående BankID-inloggningar. qr_start_secret lämnar aldrig servern.
CREATE TABLE bankid_orders (
  order_ref       TEXT PRIMARY KEY,
  qr_start_token  TEXT NOT NULL,
  qr_start_secret TEXT NOT NULL,
  started_at_ms   INTEGER NOT NULL,
  polls           INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'pending'
);
