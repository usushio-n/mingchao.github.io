PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code_hash TEXT NOT NULL UNIQUE,
  code_ciphertext TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available'
    CHECK(status IN ('available','issued','activated','disabled')),
  order_id TEXT UNIQUE,
  device_key_hash TEXT,
  device_public_jwk TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  issued_at TEXT,
  activated_at TEXT,
  disabled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cards_status ON cards(status);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL DEFAULT 'manual',
  external_order_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'paid'
    CHECK(status IN ('paid','fulfilled','refunded','cancelled')),
  card_id INTEGER UNIQUE REFERENCES cards(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  fulfilled_at TEXT
);

CREATE TABLE IF NOT EXISTS device_challenges (
  id TEXT PRIMARY KEY,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
