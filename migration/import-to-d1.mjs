// Step 2 of the RYCP -> StaffCard migration.
//
//   npm run migrate:plan    dry run: report only, writes migration/data/plan.json + import.sql, changes nothing
//   npm run migrate:apply   backs up the live StaffCard database first, then imports
//
// Safe to re-run: every record is INSERT OR IGNORE, so nothing that already exists on StaffCard
// (including edits people make after the import) is ever overwritten. The one exception is the vouch
// list of accounts that already existed on StaffCard, which gets RYCP vouches merged in (deduped by id).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transform } from './transform.mjs';
import { roleSig } from '../server/review.mjs';

const APPLY = process.argv.includes('--apply');
const DATA = new URL('./data/', import.meta.url);
const exportFile = new URL('rycp-export.json', DATA);
if (!existsSync(exportFile)) { console.error('No export found. Run: npm run migrate:export'); process.exit(1); }
const exp = JSON.parse(readFileSync(exportFile, 'utf8'));

// Run wrangler through Node directly (no shell), so SQL never needs shell quoting.
const WRANGLER = fileURLToPath(new URL('../node_modules/wrangler/bin/wrangler.js', import.meta.url));
const wrangler = (args) => execFileSync(process.execPath, [WRANGLER, ...args],
  { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
const query = (sql) => JSON.parse(wrangler(['d1', 'execute', 'staffcard', '--remote', '--json', '--command', sql]))[0].results;
const fsPath = (u) => fileURLToPath(u);

console.log('Reading what already exists on StaffCard…');
const keys = query("SELECT key FROM kv WHERE key LIKE 'users/%' OR key LIKE 'handles/%'").map((r) => r.key);
const existing = {
  users: new Set(keys.filter((k) => k.startsWith('users/')).map((k) => k.slice(6))),
  handles: new Set(keys.filter((k) => k.startsWith('handles/')).map((k) => k.slice(8))),
};
console.log(`  ${existing.users.size} existing account(s), ${existing.handles.size} handle(s) — these are never overwritten.`);

// Decision (29 Nov 2026): bring over accounts, profiles and vouches only. Members add their roles themselves.
const INCLUDE_ROLES = process.argv.includes('--with-roles');
const plan = transform(exp, existing, undefined, { includeRoles: INCLUDE_ROLES });

// Merge RYCP vouches into accounts that already exist on StaffCard.
for (const r of plan.records.filter((x) => x.mergeVouches)) {
  const id = r.key.slice('vouches/'.length);
  const cur = query(`SELECT value FROM kv WHERE key = 'vouches/${id.replace(/\D/g, '')}'`)[0];
  const have = cur ? JSON.parse(cur.value).approved || [] : [];
  const ids = new Set(have.map((v) => v.id));
  r.value = { approved: [...have, ...r.value.approved.filter((v) => !ids.has(v.id))] };
  r.upsert = true;
}

// Add RYCP roles to accounts that already exist on StaffCard (skipping ones the card already has).
const roleKey = (r) => `${String(r.server).trim().toLowerCase()}|${String(r.role).trim().toLowerCase()}`;
const mergeReport = [];
for (const r of plan.records.filter((x) => x.mergeRoles)) {
  const id = r.key.slice('merge-roles/'.length).replace(/\D/g, '');
  const [c, v] = ['content', 'verification'].map((k) => query(`SELECT value FROM kv WHERE key = '${k}/${id}'`)[0]);
  if (!c) continue;
  const content = JSON.parse(c.value);
  const verification = v ? JSON.parse(v.value) : { roles: {}, sigs: {}, notes: {} };
  verification.notes ||= {}; verification.sigs ||= {};
  const have = new Set(content.roles.map(roleKey));
  const added = [];
  for (const { role, state, queue } of r.mergeRoles) {
    if (content.roles.length >= 15 || have.has(roleKey(role))) continue;
    content.roles.push(role); have.add(roleKey(role)); added.push(`${role.role} at ${role.server} (${state})`);
    verification.roles[role.id] = state; verification.sigs[role.id] = roleSig(role);
    if (state === 'verified') verification.notes[role.id] = 'Verified on RYCP';
    if (queue) plan.records.push(queue);
  }
  if (added.length) {
    plan.records.push({ key: `content/${id}`, value: content, upsert: true }, { key: `verification/${id}`, value: verification, upsert: true });
    mergeReport.push(`${content.displayName}: +${added.length} (${added.join(', ')})`);
  }
}
plan.records = plan.records.filter((x) => !x.mergeRoles);

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const now = Date.now();
const sql = plan.records.map((r) => r.upsert
  ? `INSERT INTO kv (key, value, metadata, updated_at) VALUES (${q(r.key)}, ${q(JSON.stringify(r.value))}, NULL, ${now}) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;`
  : `INSERT OR IGNORE INTO kv (key, value, metadata, updated_at) VALUES (${q(r.key)}, ${q(JSON.stringify(r.value))}, NULL, ${now});`).join('\n');

writeFileSync(new URL('import.sql', DATA), sql + '\n');
writeFileSync(new URL('plan.json', DATA), JSON.stringify({ report: plan.report, records: plan.records.map((r) => r.key) }, null, 1));
const base = process.env.STAFFCARD_ORIGIN || 'https://staffcard.pages.dev';
writeFileSync(new URL('rycp-redirects.txt', DATA), plan.redirects.map((r) => `${r.from}  ${base}${r.to}  301`).join('\n') + '\n');

const R = plan.report;
console.log(`
Migration plan (${APPLY ? 'APPLY' : 'dry run, nothing changed'})
  Profiles to create:        ${R.profiles}   (skipped: ${R.skippedExisting} already on StaffCard, ${R.skippedInactive} not active)
  Staff roles:               ${R.roles}   (verified ${R.rolesVerified}, to review ${R.rolesInReview}, rejected ${R.rolesRejected})
  Vouches approved:          ${R.vouchesApproved}
  Vouches waiting review:    ${R.vouchesPending}
  Imported (legacy) vouches: ${R.vouchesImported}   (shown, not counted in ratings)
  Skipped vouches:           ${R.vouchesSkipped}
  Handles changed:           ${R.handleChanges.length}${R.handleChanges.length ? `\n    ${R.handleChanges.slice(0, 15).join('\n    ')}${R.handleChanges.length > 15 ? '\n    …' : ''}` : ''}
  Roles added to existing:   ${mergeReport.length ? mergeReport.join('; ') : 'none'}
  Old-link redirects:        ${plan.redirects.length} (migration/data/rycp-redirects.txt)
  Records to write:          ${plan.records.length}
  Status values seen:        ${JSON.stringify(R.statusValues)}
${R.warnings.length ? `  Warnings:\n    ${R.warnings.slice(0, 20).join('\n    ')}` : ''}`);

if (!APPLY) { console.log('\nLooks right? Run: npm run migrate:apply'); process.exit(0); }

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backup = new URL(`backup-${stamp}.sql`, DATA);
console.log(`\nBacking up the live StaffCard database to ${fsPath(backup)} …`);
wrangler(['d1', 'export', 'staffcard', '--remote', `--output=${fsPath(backup)}`]);
console.log('Importing…');
const out = wrangler(['d1', 'execute', 'staffcard', '--remote', '--yes', `--file=${fsPath(new URL('import.sql', DATA))}`]);
console.log(out.split('\n').filter((l) => /success|rows|error/i.test(l)).slice(-6).join('\n'));
const after = query("SELECT substr(key,1,instr(key,'/')-1) AS kind, COUNT(*) AS n FROM kv GROUP BY kind ORDER BY kind");
console.log('\nStaffCard now has:', after.map((r) => `${r.kind}: ${r.n}`).join(' | '));
