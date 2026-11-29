// Step 1 of the RYCP -> StaffCard migration: export RYCP's Neon database to a local JSON file.
//
//   $env:RYCP_DATABASE_URL = "<RYCP's DATABASE_URL from Netlify>"
//   npm run migrate:export
//
// Read-only: everything runs inside a READ ONLY transaction, so it cannot change RYCP.
// Output: migration/data/rycp-export.json (git-ignored: it contains user data, don't share it).
import { mkdirSync, writeFileSync } from 'node:fs';
import pg from 'pg';

const url = process.env.RYCP_DATABASE_URL;
if (!url) {
  console.error('Set RYCP_DATABASE_URL first (RYCP\'s DATABASE_URL from the Netlify project settings).');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });
await client.connect();
const tables = {};
try {
  await client.query('BEGIN READ ONLY');
  const q = async (name, sql) => {
    try { tables[name] = (await client.query(sql)).rows; }
    catch (e) { console.warn(`  ! skipped ${name}: ${e.message}`); tables[name] = []; }
    console.log(`  ${name}: ${tables[name].length} rows`);
  };
  await q('profiles', `SELECT discord_id, username, display_name, avatar_url, headline, bio, availability, skills, links,
    portfolio_type, custom_slug, account_status, updated_at FROM profiles`);
  await q('experiences', `SELECT id, user_id, server_id, server_name, server_icon_url, role_name, start_date, end_date,
    responsibilities, verification_status, created_at, updated_at FROM experiences ORDER BY id`);
  await q('reviews', `SELECT id, target_id, reviewer_id, reviewer_name, stars, message, source, status, created_at, reviewed_at
    FROM reviews ORDER BY id`);
  await q('vouches', `SELECT id, recipient_id, reviewer_id, category, stars, message, source, verification_level, status, created_at
    FROM vouches ORDER BY id`);
  await client.query('ROLLBACK');
} finally {
  await client.end();
}

mkdirSync(new URL('./data/', import.meta.url), { recursive: true });
const out = new URL('./data/rycp-export.json', import.meta.url);
writeFileSync(out, JSON.stringify({ exportedAt: new Date().toISOString(), tables }, null, 1));
console.log(`\nSaved ${out.pathname}. Next: npm run migrate:plan`);
