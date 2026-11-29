// Step 3 of the RYCP -> StaffCard migration: build rycp.pro -> StaffCard redirects from the LIVE StaffCard data,
// so every link points at the handle a member actually has (including accounts that existed before the import).
//
//   node migration/build-redirects.mjs   -> migration/data/rycp-redirects.json  ([{ source, destination, permanent }])
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ORIGIN = process.env.STAFFCARD_ORIGIN || 'https://staffcard.pages.dev';
// RYCP's own top-level pages: never redirect these, or the old site and its bot API would break.
const RYCP_ROUTES = new Set(`account ambassador api apply auth dashboard developer guide halloween leaderboard login logout
  opportunities partner-review partners preview-v2 pricing privacy ref robots.txt security signin sitemap.xml staff staff-bridge
  terms transparency u v1 favicon.ico icon.png _next`.split(/\s+/));

const WRANGLER = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const query = (sql) => JSON.parse(execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'staffcard', '--remote', '--json', '--command', sql],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))[0].results;

const exp = JSON.parse(readFileSync(new URL('./data/rycp-export.json', import.meta.url), 'utf8'));
const handles = new Map(query("SELECT substr(key, 7) AS id, json_extract(value, '$.handle') AS handle, json_extract(value, '$.status') AS status FROM kv WHERE key LIKE 'users/%'")
  .filter((u) => u.handle && u.status === 'published').map((u) => [u.id, u.handle]));

const out = new Map(); // source -> destination (first one wins)
const add = (source, handle) => {
  const first = source.split('/')[1];
  if (!first || RYCP_ROUTES.has(first.toLowerCase()) || out.has(source)) return;
  out.set(source, `${ORIGIN}/u/${handle}`);
};
let members = 0;
for (const p of exp.tables.profiles || []) {
  const handle = handles.get(String(p.discord_id));
  if (!handle) continue; // not on StaffCard (server listing, suspended...)
  members++;
  const enc = (s) => encodeURIComponent(String(s).trim());
  for (const slug of [p.custom_slug, p.discord_id].filter(Boolean)) {
    add(`/${enc(slug)}`, handle);
    add(`/${enc(slug)}/review`, handle);
  }
  add(`/u/${enc(p.discord_id)}`, handle);
}
const list = [...out].map(([source, destination]) => ({ source, destination, permanent: true }));
writeFileSync(new URL('./data/rycp-redirects.json', import.meta.url), JSON.stringify(list, null, 1) + '\n');
console.log(`${list.length} redirects for ${members} members -> migration/data/rycp-redirects.json`);
console.log(list.filter((r) => /^\/(qfx|x0zv)(\/|$)/i.test(r.source)).map((r) => `  ${r.source} -> ${r.destination}`).join('\n'));
