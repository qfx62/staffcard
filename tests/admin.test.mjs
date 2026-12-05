// Admin dashboard: every approved/rejected vouch, and managing accounts.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.__staffcardTestStore = {
  async get(k, { type } = {}) { if (!mem.has(k)) return null; const v = mem.get(k).data; return type === 'json' ? JSON.parse(v) : v; },
  async getWithMetadata(k) { return mem.has(k) ? mem.get(k) : null; },
  async set(k, data, { metadata, onlyIfNew } = {}) { if (onlyIfNew && mem.has(k)) return { modified: false }; mem.set(k, { data, metadata }); return { modified: true }; },
  async setJSON(k, v, opts = {}) { return this.set(k, JSON.stringify(v), opts); },
  async delete(k) { mem.delete(k); },
  async list(prefix, { limit = 200 } = {}) {
    return [...mem.entries()].filter(([k]) => k.startsWith(prefix)).slice(0, limit).map(([key, v]) => ({ key, value: JSON.parse(v.data) }));
  },
  async lastKey(prefix) { return [...mem.keys()].filter((k) => k.startsWith(prefix)).sort().pop() || null; },
};
process.env.SESSION_SECRET = 'test-secret-'.padEnd(48, 'x');
process.env.STAFF_DISCORD_IDS = '';
const ROLES = { admin: '1576683753856835704', verify: '1576683822106411119' };
globalThis.__staffcardMemberRoles = async (id) => ({ '900': [ROLES.admin], '902': [ROLES.verify] }[id] || []);

const { sessionCookie } = await import('../server/server.mjs');
const account = (await import('../server/account.mjs')).default;
const vouch = (await import('../server/vouch.mjs')).default;
const admin = (await import('../server/admin.mjs')).default;

const ORIGIN = 'https://staffcard.test';
const call = async (handler, path, { method = 'GET', id, body } = {}, params = {}) => {
  const r = await handler(new Request(ORIGIN + path, {
    method,
    headers: { ...(id ? { cookie: sessionCookie(id).split(';')[0] } : {}), ...(method !== 'GET' ? { origin: ORIGIN, 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }), { params });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const adm = (action, opts = {}) => call(admin, `/api/admin/${action}`, { id: '900', ...opts }, { action: action.split('?')[0] });

async function makeCard(id, handle, name, roles = []) {
  mem.set(`users/${id}`, { data: JSON.stringify({ discordId: id, discordUsername: handle, handle: null, status: 'draft', createdAt: new Date().toISOString() }) });
  assert.equal((await call(account, '/api/handle', { method: 'POST', id, body: { handle } })).status, 200);
  const content = { displayName: name, headline: 'Moderator', bio: 'I moderate big Discord servers and like it a lot.', availability: 'open', specialties: [], links: [], roles };
  assert.equal((await call(account, '/api/profile', { method: 'PUT', id, body: { content } })).status, 200);
  assert.equal((await call(account, '/api/profile', { method: 'POST', id, body: { action: 'publish' } })).status, 200);
}

const ROLE = { id: 'r1', server: 'Emberfall', role: 'Moderator', start: '2025-01', end: '', members: 5000, summary: 'Handled reports.', invite: 'discord.gg/good' };
// Discord invites, as Discord would answer them (no network in tests).
globalThis.__staffcardInvite = async (code) => (code === 'good'
  ? { guild: { id: '1234567890123456789', name: 'Emberfall SMP', icon: 'a'.repeat(32) }, approximate_member_count: 41200 } : null);


test('setup', async () => {
  await makeCard('500', 'nova', 'Nova', [ROLE]);
  await makeCard('501', 'kai', 'Kai');
  await makeCard('502', 'moby', 'Moby');
  await makeCard('900', 'boss', 'Boss');
});

test('the queue carries the member and server details reviewers need', async () => {
  const q = (await adm('queue')).body;
  const r = q.roles.find((x) => x.handle === 'nova');
  assert.equal(r.owner.handle, 'nova');
  assert.equal(r.owner.name, 'Nova');
  assert.ok(r.owner.avatar.startsWith('http'));
  assert.equal(r.owner.totalRoles, 1);
  assert.deepEqual(r.otherRoles, []);
  assert.equal(r.inviteUrl, 'https://discord.gg/good');
  assert.equal(r.guildName, 'Emberfall SMP');
  assert.equal(r.members, 41200, 'member count comes from Discord');
  assert.match(r.logoUrl, /^https:\/\/cdn\.discordapp\.com\/icons\/1234567890123456789\//);
  assert.equal(r.lookupUrl, null);
});

test('only admins see all vouches and accounts', async () => {
  for (const a of ['all-vouches', 'accounts', 'account?id=500']) {
    assert.equal((await adm(a, { id: '902' })).status, 403, a);
    assert.equal((await adm(a, { id: '501' })).status, 403, a);
  }
});

test('rejected vouches are kept and can be restored, removed again, and deleted', async () => {
  assert.equal((await call(vouch, '/api/vouch', { method: 'POST', id: '501', body: { handle: 'nova', rating: 5, text: 'Great moderator, handled our reports for months.' } })).status, 200);
  const q = (await adm('queue')).body;
  assert.equal((await adm('review', { method: 'POST', body: { key: q.vouches[0].key, decision: 'reject', note: 'Looks traded' } })).status, 200);

  let all = (await adm('all-vouches')).body;
  assert.equal(all.approved.length, 0);
  assert.equal(all.rejected.length, 1);
  const r = all.rejected[0];
  assert.equal(r.status, 'rejected');
  assert.equal(r.note, 'Looks traded');
  assert.equal(r.targetHandle, 'nova');
  assert.match(r.text, /Great moderator/);

  // Approve it after all.
  assert.equal((await adm('vouch-action', { method: 'POST', body: { targetId: r.targetId, vouchId: r.id, action: 'restore' } })).status, 200);
  all = (await adm('all-vouches')).body;
  assert.equal(all.approved.length, 1);
  assert.equal(all.rejected.length, 0);
  assert.ok(mem.has('vouchedby/500:501'));

  // Take it off the card: it moves to the rejected list as "removed".
  assert.equal((await adm('vouch-action', { method: 'POST', body: { targetId: '500', vouchId: r.id, action: 'remove', note: 'Alt account' } })).status, 200);
  all = (await adm('all-vouches')).body;
  assert.equal(all.approved.length, 0);
  assert.equal(all.rejected[0].status, 'removed');
  assert.equal((await call(account, '/api/me', { id: '500' })).status, 200);

  // Delete the record for good.
  assert.equal((await adm('vouch-action', { method: 'POST', body: { targetId: '500', vouchId: r.id, action: 'delete' } })).status, 200);
  assert.equal((await adm('all-vouches')).body.rejected.length, 0);
  assert.equal((await adm('vouch-action', { method: 'POST', body: { targetId: '500', vouchId: r.id, action: 'restore' } })).status, 404);
});

test('accounts: list, details, suspend, roles, unpublish, release handle, delete', async () => {
  const list = (await adm('accounts')).body.accounts;
  const nova = list.find((a) => a.handle === 'nova');
  assert.equal(nova.status, 'published');
  assert.equal(nova.roles, 1);
  assert.equal(nova.inReview, 1);

  const detail = (await adm('account?id=500')).body.account;
  assert.equal(detail.roles[0].state, 'in_review');

  // Verify the role straight from the account page: the queue item goes away.
  assert.equal((await adm('account-action', { method: 'POST', body: { id: '500', action: 'role', roleId: detail.roles[0].id, state: 'verified' } })).status, 200);
  assert.equal((await adm('account?id=500')).body.account.roles[0].state, 'verified');
  assert.equal((await adm('queue')).body.roles.length, 0);
  // Back to review puts it in the queue again.
  assert.equal((await adm('account-action', { method: 'POST', body: { id: '500', action: 'role', roleId: detail.roles[0].id, state: 'in_review' } })).status, 200);
  assert.equal((await adm('queue')).body.roles.length, 1);

  assert.equal((await adm('account-action', { method: 'POST', body: { id: '500', action: 'suspend', reason: 'Fake roles' } })).status, 200);
  assert.equal((await adm('accounts')).body.accounts.find((a) => a.id === '500').suspended, true);
  assert.equal((await adm('account-action', { method: 'POST', body: { id: '500', action: 'unsuspend' } })).status, 200);
  assert.equal((await adm('account-action', { method: 'POST', body: { id: '900', action: 'suspend' } })).status, 409);

  assert.equal((await adm('account-action', { method: 'POST', body: { id: '502', action: 'unpublish' } })).status, 200);
  assert.equal((await adm('account?id=502')).body.account.status, 'draft');

  assert.equal((await adm('account-action', { method: 'POST', body: { id: '501', action: 'release-handle', note: 'Impersonation' } })).status, 200);
  assert.equal(mem.has('handles/kai'), false);
  assert.equal((await adm('account?id=501')).body.account.handle, null);

  assert.equal((await adm('account-action', { method: 'POST', body: { id: '500', action: 'delete', confirm: 'wrong' } })).status, 422);
  assert.equal((await adm('account-action', { method: 'POST', body: { id: '500', action: 'delete', confirm: '@nova' } })).status, 200);
  assert.equal(mem.has('users/500'), false);
  assert.equal((await adm('account?id=500')).status, 404);
  assert.equal((await adm('account-action', { method: 'POST', body: { id: '900', action: 'delete', confirm: '@boss' } })).status, 409);
});
