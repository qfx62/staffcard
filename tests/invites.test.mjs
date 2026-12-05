// Server invites on staff roles: required for new or changed roles, details always from Discord.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.__staffcardTestStore = {
  async get(k, { type } = {}) { if (!mem.has(k)) return null; const v = mem.get(k).data; return type === 'json' ? JSON.parse(v) : v; },
  async getWithMetadata(k) { return mem.has(k) ? mem.get(k) : null; },
  async set(k, data, { metadata, onlyIfNew } = {}) { if (onlyIfNew && mem.has(k)) return { modified: false }; mem.set(k, { data, metadata }); return { modified: true }; },
  async setJSON(k, v, opts = {}) { return this.set(k, JSON.stringify(v), opts); },
  async delete(k) { mem.delete(k); },
  async list(prefix, { limit = 200 } = {}) { return [...mem.entries()].filter(([k]) => k.startsWith(prefix)).slice(0, limit).map(([key, v]) => ({ key, value: JSON.parse(v.data) })); },
  async lastKey(prefix) { return [...mem.keys()].filter((k) => k.startsWith(prefix)).sort().pop() || null; },
};
process.env.SESSION_SECRET = 'test-secret-'.padEnd(48, 'x');
let lookups = 0;
globalThis.__staffcardInvite = async (code) => { lookups++; return code === 'good'
  ? { guild: { id: '1234567890123456789', name: 'Emberfall SMP', icon: 'b'.repeat(32) }, approximate_member_count: 41200 } : null; };

const { sessionCookie } = await import('../server/server.mjs');
const account = (await import('../server/account.mjs')).default;
const preview = (await import('../server/role-invites.mjs')).default;
const ID = '555555555555555555';
const call = async (handler, path, { method = 'GET', id = ID, body } = {}) => {
  const r = await handler(new Request(`https://staffcard.test${path}`, { method,
    headers: { cookie: sessionCookie(id).split(';')[0], ...(method !== 'GET' ? { origin: 'https://staffcard.test', 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined }), { params: {} });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const save = (roles) => call(account, '/api/profile', { method: 'PUT', body: { content: { displayName: 'Nova', roles } } });

test('setup', () => {
  mem.set(`users/${ID}`, { data: JSON.stringify({ discordId: ID, discordUsername: 'nova', handle: 'nova', status: 'draft', createdAt: new Date().toISOString() }) });
});

test('a new role needs a working invite', async () => {
  const role = { id: 'rnew000001', server: 'Emberfall', role: 'Mod', start: '2025-01' };
  let r = await save([role]);
  assert.equal(r.status, 422);
  assert.match(r.body.error, /add an invite link to Emberfall/);
  r = await save([{ ...role, invite: 'discord.gg/expired' }]);
  assert.equal(r.status, 422);
  assert.match(r.body.error, /doesn't work/);
  r = await save([{ ...role, invite: 'https://discord.gg/good', guildName: 'Fake name', guildId: '999999999999999999', members: 9999999 }]);
  assert.equal(r.status, 200);
  const saved = r.body.content.roles[0];
  assert.equal(saved.invite, 'good');
  assert.equal(saved.guildName, 'Emberfall SMP', 'details come from Discord, not the browser');
  assert.equal(saved.guildId, '1234567890123456789');
  assert.equal(saved.members, 41200);
  assert.ok(mem.has(`queue/role/${ID}:rnew000001`));
  assert.equal(JSON.parse(mem.get(`queue/role/${ID}:rnew000001`).data).invite, 'good');
});

test('lookups are cached, unchanged roles without an invite still save', async () => {
  const before = lookups;
  const me = (await call(account, '/api/me')).body;
  assert.equal((await save(me.content.roles)).status, 200);
  assert.equal(lookups, before, 'cached answer reused');
  // a role saved before invites were required keeps working until it's edited
  const content = JSON.parse(mem.get(`content/${ID}`).data);
  content.roles.push({ id: 'rold000001', server: 'Kraken', role: 'Support', start: '2024-01', end: '', members: null, summary: '', logo: null });
  mem.set(`content/${ID}`, { data: JSON.stringify(content) });
  const all = (await call(account, '/api/me')).body.content.roles;
  assert.equal((await save(all)).status, 200, 'untouched old role is fine');
  const edited = all.map((r) => (r.id === 'rold000001' ? { ...r, role: 'Admin' } : r));
  const r = await save(edited);
  assert.equal(r.status, 422, 'editing it needs an invite');
  assert.match(r.body.error, /Role 2: add an invite link to Kraken/);
});

test('the editor can preview an invite', async () => {
  const ok = await call(preview, '/api/server-invite?invite=discord.gg/good');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.guild.name, 'Emberfall SMP');
  assert.match(ok.body.guild.iconUrl, /cdn\.discordapp\.com\/icons\//);
  assert.equal((await call(preview, '/api/server-invite?invite=discord.gg/nope')).status, 404);
  assert.equal((await call(preview, '/api/server-invite?invite=not%20an%20invite!')).status, 422);
});
