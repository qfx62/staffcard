// Key-value storage on Cloudflare D1 (SQLite). Same interface the handlers already use:
//   get(key, {type: 'json'|'arrayBuffer'|'text'}), getWithMetadata, set(key, data, {metadata, onlyIfNew}), setJSON
// onlyIfNew is an INSERT OR IGNORE on the primary key, so handle claims are atomic.
// Table: see schema.sql.

const toArrayBuffer = (v) => {
  if (v == null) return null;
  if (v instanceof ArrayBuffer) return v;
  if (ArrayBuffer.isView(v)) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
  if (Array.isArray(v)) return Uint8Array.from(v).buffer; // D1 returns BLOBs as number arrays
  if (typeof v === 'string') return new TextEncoder().encode(v).buffer;
  return null;
};
const toText = (v) => (typeof v === 'string' ? v : new TextDecoder().decode(toArrayBuffer(v)));
const decode = (v, type) => {
  if (type === 'arrayBuffer') return toArrayBuffer(v);
  if (type === 'json') return JSON.parse(toText(v));
  return toText(v);
};

export function d1Store(db) {
  return {
    async get(key, { type } = {}) {
      const row = await db.prepare('SELECT value FROM kv WHERE key = ?1').bind(key).first();
      return row ? decode(row.value, type) : null;
    },
    async getWithMetadata(key, { type } = {}) {
      const row = await db.prepare('SELECT value, metadata FROM kv WHERE key = ?1').bind(key).first();
      if (!row) return null;
      return { data: decode(row.value, type), metadata: row.metadata ? JSON.parse(row.metadata) : null };
    },
    async set(key, data, { metadata, onlyIfNew } = {}) {
      const value = typeof data === 'string' ? data : toArrayBuffer(data);
      const meta = metadata ? JSON.stringify(metadata) : null;
      const sql = onlyIfNew
        ? 'INSERT OR IGNORE INTO kv (key, value, metadata, updated_at) VALUES (?1, ?2, ?3, ?4)'
        : `INSERT INTO kv (key, value, metadata, updated_at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, metadata = excluded.metadata, updated_at = excluded.updated_at`;
      const res = await db.prepare(sql).bind(key, value, meta, Date.now()).run();
      return { modified: (res?.meta?.changes ?? 0) > 0 };
    },
    async setJSON(key, value, opts = {}) {
      return this.set(key, JSON.stringify(value), opts);
    },
    async delete(key) {
      await db.prepare('DELETE FROM kv WHERE key = ?1').bind(key).run();
    },
    /**
     * Entries under a prefix. Default: oldest first. With `after`, only keys after that key,
     * in key order (used for the event feed, whose keys start with a timestamp).
     */
    async list(prefix, { limit = 200, after = null } = {}) {
      const end = prefix + String.fromCharCode(0xffff);
      const res = after
        ? await db.prepare('SELECT key, value FROM kv WHERE key > ?1 AND key < ?2 ORDER BY key ASC LIMIT ?3').bind(after > prefix ? after : prefix, end, limit).all()
        : await db.prepare('SELECT key, value FROM kv WHERE key >= ?1 AND key < ?2 ORDER BY updated_at ASC LIMIT ?3').bind(prefix, end, limit).all();
      return (res?.results || []).map((r) => ({ key: r.key, value: decode(r.value, 'json') }));
    },
    /** How many keys start with a prefix. */
    async count(prefix) {
      const row = await db.prepare('SELECT COUNT(*) AS n FROM kv WHERE key >= ?1 AND key < ?2')
        .bind(prefix, prefix + String.fromCharCode(0xffff)).first();
      return Number(row?.n || 0);
    },
    /** The last key under a prefix (in key order), or null. */
    async lastKey(prefix) {
      const row = await db.prepare('SELECT key FROM kv WHERE key >= ?1 AND key < ?2 ORDER BY key DESC LIMIT 1')
        .bind(prefix, prefix + String.fromCharCode(0xffff)).first();
      return row?.key || null;
    },
  };
}
