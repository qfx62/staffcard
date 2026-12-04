// Notifications, reports, team roles, Explore listings, featured spots, suspension, reserved handles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleFormatProblem, handleProblem } from '../public/js/shared.mjs';

const mem = new Map();
globalThis.__staffcardTestStore = {
  async get(k, { type } = {}) { if (!mem.has(k)) return null; const v = mem.get(k).data; return type === 'json' ? JSON.parse(v) : v; },
  async getWithMetadata(k) { return mem.has(k) ? mem.get(k) : null; },
  async set(k, data, { metadata, onlyIfNew } = {}) { if (onlyIfNew && mem.has(k)) return { modified: false }; mem.set(k, { data, metadata }); return { modified: true }; },
  async setJSON(k, v, opts = {}) { return this.set(k, JSON.stringify(v), opts); },
  async delete(k) { mem.delete(k); },
  async list(prefix, { after = null, limit = 200 } = {}) {
    let rows = [...mem.entries()].filter(([k]) => k.startsWith(prefix));
    if (after) rows = rows.filter(([k]) => k > after).sort(([a], [b]) => (a < b ? -1 : 1));
    return rows.slice(0, limit).map(([key, v]) => ({ key, value: JSON.parse(v.data) }));
  },
  async lastKey(prefix) { return [...mem.keys()].filter((k) => k.startsWith(prefix)).sort().pop() || null; },
};
process.env.SESSION_SECRET = 'test-secret-'.padEnd(48, 'x');
process.env.STAFF_DISCORD_IDS = '';

// Discord roles in the StaffCard server, per user (the real site asks Discord).
const ROLES = { admin: '1576683753856835704', staff: '1576683940536787026', verify: '1576683822106411119' };
const memberRoles = { '900': [ROLES.admin], '901': [ROLES.staff], '902': [ROLES.verify] };
globalThis.__staffcardMemberRoles = async (id) => memberRoles[id] || [];
globalThis.__staffcardInvite = async (code) => (code === 'good'
  ? { guild: { id: '7777', name: 'Emberfall', icon: null }, approximate_member_count: 5200, approximate_presence_count: 800, expires_at: null }
  : code === 'temp' ? { guild: { id: '7778', name: 'Temp' }, expires_at: '2030-01-01T00:00:00Z' } : null);

const { sessionCookie } = await import('../server/server.mjs');
const account = (await import('../server/account.mjs')).default;
const vouch = (await import('../server/vouch.mjs')).default;
const admin = (await import('../server/admin.mjs')).default;
const report = (await import('../server/report.mjs')).default;
const notifications = (await import('../server/notify.mjs')).default;
const explore = (await import('../server/explore.mjs')).default;
const page = (await import('../server/profile-page.mjs')).default;

const ORIGIN = 'https://staffcard.test';
const req = (path, { method = 'GET', id, body } = {}) => new Request(ORIGIN + path, {
  method,
  headers: { ...(id ? { cookie: sessionCookie(id).split(';')[0] } : {}), ...(method !== 'GET' ? { origin: ORIGIN, 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});
const call = async (handler, path, opts = {}, params = {}) => { const r = await handler(req(path, opts), { params }); return { status: r.status, body: await r.json().catch(() => null) }; };
const adminCall = (action, opts) => call(admin, `/api/admin/${action}`, opts, { action: action.split('?')[0] });
const exploreCall = (action, opts) => call(explore, `/api/explore/${action}`, opts, { action });

async function makeCard(id, handle, name) {
  mem.set(`users/${id}`, { data: JSON.stringify({ discordId: id, discordUsername: handle, handle: null, status: 'draft', createdAt: new Date().toISOString() }) });
  assert.equal((await call(account, '/api/handle', { method: 'POST', id, body: { handle } })).status, 200);
  const content = { displayName: name, headline: 'Moderator', bio: 'I moderate big Discord servers and like it a lot.', availability: 'open', specialties: ['Moderation'], links: [], roles: [] };
  assert.equal((await call(account, '/api/profile', { method: 'PUT', id, body: { content } })).status, 200);
  assert.equal((await call(account, '/api/profile', { method: 'POST', id, body: { action: 'publish' } })).status, 200);
}

test('handles: dashboard-like and impersonating names are blocked, old ones still open', () => {
  for (const bad of ['dashboard', 'dash-board', 'explore', 'reports', 'staffcard-team', 'officialnova', 'admin-joe', 'https-site', '109176932318761788', 'support-team'])
    assert.ok(handleProblem(bad), bad);
  for (const ok of ['nova', 'nova-mods', 'cheese', 'modmail']) assert.equal(handleProblem(ok), null, ok);
  assert.equal(handleFormatProblem('officialgrid'), null); // an older card keeps working
});

test('team roles decide what the dashboard shows', async () => {
  assert.equal((await adminCall('me', { id: '555' })).status, 403);
  assert.deepEqual((await adminCall('me', { id: '900' })).body.perms, { admin: true, staff: true, verify: true, any: true });
  assert.deepEqual((await adminCall('me', { id: '901' })).body.perms, { admin: false, staff: true, verify: false, any: true });
  assert.equal((await adminCall('reports', { id: '901' })).status, 403);
  assert.equal((await adminCall('reports', { id: '902' })).status, 403);
  assert.equal((await adminCall('reports', { id: '900' })).status, 200);
});

test('vouch decisions notify the author and the card owner', async () => {
  await makeCard('100', 'nova', 'Nova');
  await makeCard('101', 'kai', 'Kai');
  assert.equal((await call(vouch, '/api/vouch', { method: 'POST', id: '101', body: { handle: 'nova', rating: 5, text: 'Great moderator, handled our reports for months.' } })).status, 200);
  let n = (await call(notifications, '/api/notifications', { id: '100' })).body;
  assert.equal(n.unread, 1);
  assert.match(n.items[0].title, /left you a vouch/);

  const q = (await adminCall('queue', { id: '902' })).body; // verification team: no vouches
  assert.equal(q.vouches.length, 0);
  const sq = (await adminCall('queue', { id: '901' })).body;
  assert.equal(sq.vouches.length, 1);
  assert.ok(Array.isArray(sq.vouches[0].context.flags));
  assert.equal((await adminCall('review', { id: '902', method: 'POST', body: { key: sq.vouches[0].key, decision: 'approve' } })).status, 409);
  assert.equal((await adminCall('review', { id: '901', method: 'POST', body: { key: sq.vouches[0].key, decision: 'approve' } })).status, 200);

  n = (await call(notifications, '/api/notifications', { id: '100' })).body;
  assert.match(n.items[0].title, /Kai vouched for you/);
  const a = (await call(notifications, '/api/notifications', { id: '101' })).body;
  assert.match(a.items[0].title, /Your vouch for @nova was approved/);
  assert.equal((await call(notifications, '/api/notifications', { id: '101', method: 'POST', body: { action: 'read' } })).status, 200);
  assert.equal((await call(notifications, '/api/notifications', { id: '101' })).body.unread, 0);

  // Rejected vouches tell the author why.
  await makeCard('102', 'zed', 'Zed');
  await call(vouch, '/api/vouch', { method: 'POST', id: '102', body: { handle: 'nova', rating: 4, text: 'Solid work on our events team last year.' } });
  const key = (await adminCall('queue', { id: '901' })).body.vouches[0].key;
  const bulk = await adminCall('review-bulk', { id: '901', method: 'POST', body: { keys: [key], decision: 'reject', note: 'Too vague' } });
  assert.equal(bulk.body.done, 1);
  const z = (await call(notifications, '/api/notifications', { id: '102' })).body;
  assert.match(z.items[0].title, /wasn't approved/);
  assert.equal(z.items[0].text, 'Too vague');

  // Admins can take an approved vouch off again.
  const card = (await adminCall('vouches?handle=nova', { id: '900' })).body;
  assert.equal(card.vouches.length, 1);
  assert.equal((await adminCall('remove-vouch', { id: '900', method: 'POST', body: { handle: 'nova', vouchId: card.vouches[0].id, note: 'Fake' } })).status, 200);
  assert.equal((await adminCall('vouches?handle=nova', { id: '900' })).body.vouches.length, 0);
});

test('reports: one per person, admins only, suspend hides the card', async () => {
  assert.equal((await call(report, '/api/report', { method: 'POST', id: '100', body: { handle: 'nova', reason: 'fake_roles', text: 'This is me' } })).status, 403);
  assert.equal((await call(report, '/api/report', { method: 'POST', id: '101', body: { handle: 'nova', reason: 'nope', text: 'Something is off here' } })).status, 422);
  assert.equal((await call(report, '/api/report', { method: 'POST', id: '101', body: { handle: 'nova', reason: 'fake_roles', text: 'Those roles are not real.' } })).status, 200);
  assert.equal((await call(report, '/api/report', { method: 'POST', id: '101', body: { handle: 'nova', reason: 'fake_roles', text: 'Those roles are not real.' } })).status, 409);
  assert.equal((await call(report, '/api/report?handle=nova', { id: '101' })).body.already, true);

  const list = (await adminCall('reports', { id: '900' })).body.reports;
  assert.equal(list.length, 1);
  assert.equal((await adminCall('report', { id: '900', method: 'POST', body: { id: list[0].id, action: 'suspend', note: 'Fake roles' } })).status, 200);
  assert.equal((await page(req('/u/nova'), { params: { handle: 'nova' } })).status, 404);
  assert.equal((await call(account, '/api/profile', { method: 'POST', id: '100', body: { action: 'publish' } })).status, 403);
  assert.match((await call(notifications, '/api/notifications', { id: '101' })).body.items[0].title, /took action/);
  assert.match((await call(notifications, '/api/notifications', { id: '100' })).body.items[0].title, /hidden/);

  assert.equal((await adminCall('suspend', { id: '900', method: 'POST', body: { handle: 'nova', on: false } })).status, 200);
  assert.equal((await page(req('/u/nova'), { params: { handle: 'nova' } })).status, 200);
});

test('explore: listings need a permanent invite and review, featured goes first', async () => {
  assert.equal((await exploreCall('listing', { method: 'POST', id: '101', body: { invite: 'discord.gg/temp', title: 'Need mods', roles: ['Moderator'], description: 'x'.repeat(50) } })).status, 422);
  assert.equal((await exploreCall('listing', { method: 'POST', id: '101', body: { invite: 'discord.gg/bad', title: 'Need mods', roles: ['Moderator'], description: 'x'.repeat(50) } })).status, 422);
  const ok = await exploreCall('listing', { method: 'POST', id: '101', body: { invite: 'https://discord.gg/good', title: 'Looking for moderators', roles: ['Moderator', 'Fake'], description: 'A friendly gaming server that needs active moderators in the EU evening.' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.listing.roles, ['Moderator']);
  assert.equal((await exploreCall('listing', { method: 'POST', id: '102', body: { invite: 'good', title: 'Mine now', roles: ['Admin'], description: 'y'.repeat(50) } })).status, 409);
  assert.equal((await exploreCall('servers')).body.servers.length, 0); // not live before review

  assert.equal((await adminCall('listing', { id: '902', method: 'POST', body: { id: '7777', action: 'approve' } })).status, 403);
  assert.equal((await adminCall('listing', { id: '901', method: 'POST', body: { id: '7777', action: 'approve' } })).status, 200);
  const live = (await exploreCall('servers')).body.servers;
  assert.equal(live.length, 1);
  assert.equal(live[0].members, 5200);
  assert.equal(live[0].invite, 'https://discord.gg/good');
  assert.match((await call(notifications, '/api/notifications', { id: '101' })).body.items[0].title, /live on Explore/);

  // Feature request → admin switches it on after payment.
  const fr = await exploreCall('feature-request', { method: 'POST', id: '101', body: { kind: 'server', guildId: '7777', months: 2 } });
  assert.equal(fr.status, 200);
  assert.equal((await exploreCall('feature-request', { method: 'POST', id: '101', body: { kind: 'server', guildId: '7777', months: 1 } })).status, 409);
  assert.equal((await adminCall('listing', { id: '901', method: 'POST', body: { id: '7777', action: 'feature' } })).status, 403); // staff can't feature
  const reqs = (await adminCall('featured', { id: '900' })).body.requests;
  assert.equal((await adminCall('feature-request', { id: '900', method: 'POST', body: { id: reqs[0].id, action: 'activate' } })).status, 200);
  assert.equal((await exploreCall('servers')).body.servers[0].featured, true);

  // Staff directory: featured cards first, suspended ones never.
  assert.equal((await adminCall('feature-staff', { id: '900', method: 'POST', body: { handle: 'zed', days: 30 } })).status, 200);
  const staff = (await exploreCall('staff')).body.staff;
  assert.ok(staff.find((p) => p.handle === 'zed').featured);
  assert.ok(staff.some((p) => p.handle === 'kai'));
});

test('deleting an account also removes its notifications, reports and listings', async () => {
  const { deleteAccount } = await import('../server/delete-account.mjs');
  const { loadAccount } = await import('../server/server.mjs');
  await deleteAccount('101', await loadAccount('101'));
  for (const k of mem.keys()) {
    assert.ok(!k.startsWith('notif/101/'), k);
    assert.ok(!k.startsWith('listings/7777'), k);
  }
  // The event feed and the team's log keep their minimal records (like the review log).
  const left = [...mem.entries()].filter(([k, v]) => !/^(events|adminlog|reviewlog)\//.test(k) && (() => { try { const o = JSON.parse(v.data); return o.reporterId === '101' || o.userId === '101'; } catch { return false; } })());
  assert.deepEqual(left.map(([k]) => k), []);
});
