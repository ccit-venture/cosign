/**
 * Skema final (bentuk paling baru). Satu-satunya sumber kebenaran:
 * - `bun run db:migrate`/boot server menjalankan ini lewat `src/data/migrate.ts`
 * - `bun run d1:migration:build` menulis `migrations/d1/0001_init.sql` dari
 *   konstanta yang sama (dijaga oleh test supaya tidak drift)
 */
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  full_name TEXT,
  bio TEXT,
  avatar_path TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',        -- 'member' | 'admin' | 'superadmin'
  status TEXT NOT NULL DEFAULT 'active',      -- 'active' | 'suspended'
  suspended_at TEXT,
  suspended_reason TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS karya (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  judul TEXT NOT NULL,
  deskripsi TEXT,
  kategori TEXT,
  tipe TEXT NOT NULL DEFAULT '2d',            -- '2d' | '3d'
  status TEXT NOT NULL DEFAULT 'published',   -- 'published' | 'taken_down'
  takedown_reason TEXT,
  takedown_by TEXT,
  takedown_at TEXT,
  view_box TEXT NOT NULL DEFAULT '0 0 900 1200',
  render_mode TEXT NOT NULL DEFAULT 'canvas', -- 'canvas' | 'vector'
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS karya_parts (
  id TEXT PRIMARY KEY,
  karya_id TEXT NOT NULL,
  kategori TEXT NOT NULL,                     -- 'head' | 'body' | 'background'
  media_path TEXT NOT NULL,
  media_type TEXT,
  slot_id TEXT,
  anchor_x REAL NOT NULL DEFAULT 0.5,
  anchor_y REAL NOT NULL DEFAULT 0.5,
  width_ratio REAL,
  natural_w INTEGER,
  natural_h INTEGER,
  is_default INTEGER NOT NULL DEFAULT 0,
  size_override INTEGER NOT NULL DEFAULT 0,
  svg_markup TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS karya_slots (
  id TEXT PRIMARY KEY,
  karya_id TEXT NOT NULL,
  slot_key TEXT NOT NULL,
  label TEXT NOT NULL,
  z_index INTEGER NOT NULL DEFAULT 0,
  swappable INTEGER NOT NULL DEFAULT 1,
  anchor_x REAL NOT NULL DEFAULT 0.5,
  anchor_y REAL NOT NULL DEFAULT 0.5,
  size_ratio REAL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_karya_slots_key ON karya_slots(karya_id, slot_key);
CREATE INDEX IF NOT EXISTS idx_karya_slots_z ON karya_slots(karya_id, z_index);

CREATE TABLE IF NOT EXISTS likes (
  karya_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (karya_id, user_id)
);

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  karya_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_comments_karya ON comments(karya_id, created_at);

CREATE TABLE IF NOT EXISTS moderation_log (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  reason TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_moderation_log_created ON moderation_log(created_at DESC);

CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL,
  followee_id TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (follower_id, followee_id),
  CHECK (follower_id <> followee_id)
);
CREATE INDEX IF NOT EXISTS idx_follows_followee ON follows(followee_id);

CREATE TABLE IF NOT EXISTS karya_assets (
  id TEXT PRIMARY KEY,
  karya_id TEXT NOT NULL,
  nama TEXT,
  media_path TEXT NOT NULL,
  media_type TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
`;
