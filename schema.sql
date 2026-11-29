-- StaffCard storage on Cloudflare D1.
-- Apply with:  npx wrangler d1 execute staffcard --remote --file=schema.sql
-- Keys: users/{id}, handles/{handle}, content/{id}, appearance/{id},
--       verification/{id}, vouches/{id}, avatars/{id}  (see server/server.mjs)
CREATE TABLE IF NOT EXISTS kv (
  key        TEXT PRIMARY KEY,
  value      BLOB NOT NULL,     -- JSON text, or raw image bytes for avatars
  metadata   TEXT,              -- JSON, e.g. {"type":"image/webp"}
  updated_at INTEGER NOT NULL   -- ms since epoch
);
