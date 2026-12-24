-- OrStore Bénin — Schéma Cloudflare D1 (SQLite)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT DEFAULT '',
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price >= 0),
  orig_price INTEGER,
  category TEXT NOT NULL,
  emoji TEXT DEFAULT '📦',
  photo_url TEXT,
  photos_json TEXT DEFAULT '[]',
  photo_key TEXT,
  location TEXT DEFAULT 'Cotonou',
  stock INTEGER NOT NULL DEFAULT 10,
  is_new INTEGER NOT NULL DEFAULT 1,
  featured INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  seller_name TEXT DEFAULT 'OrStore',
  seller_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  customer_name TEXT NOT NULL,
  customer_phone TEXT DEFAULT '',
  customer_email TEXT DEFAULT '',
  channel TEXT NOT NULL DEFAULT 'site' CHECK (channel IN ('site', 'whatsapp')),
  items_json TEXT NOT NULL,
  total INTEGER NOT NULL,
  note TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'shipping', 'delivered', 'cancelled')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  customer_name TEXT NOT NULL,
  customer_email TEXT DEFAULT '',
  last_message TEXT DEFAULT '',
  last_at INTEGER NOT NULL,
  unread_admin INTEGER NOT NULL DEFAULT 0,
  unread_customer INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL,
  ctx_json TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS contact_messages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  subject TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_cat ON products(category);
CREATE INDEX IF NOT EXISTS idx_products_created ON products(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_conversations_last ON conversations(last_at DESC);

INSERT OR IGNORE INTO settings (key, value) VALUES
  ('wa_number', '22900000000'),
  ('phone_display', '+229 — (à renseigner)'),
  ('email', 'contact@orstore-benin.bj'),
  ('address', 'Cotonou, Bénin'),
  ('facebook', ''),
  ('telegram', ''),
  ('instagram', '');
