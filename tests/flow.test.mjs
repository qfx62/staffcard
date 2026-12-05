// End-to-end tests for step 1 (sign-in -> claim -> edit -> publish -> public page),
// running the real function handlers against an in-memory store.  Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanContent, handleProblem, profileUrl, renderCard } from '../public/js/shared.mjs';

/* ---------- in-memory stand-in for Netlify Blobs ---------- */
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
// Discord invites, as Discord would answer them (no network in tests).
globalThis.__staffcardInvite = async (code) => (code === 'good'
  ? { guild: { id: '1234567890123456789', name: 'Emberfall SMP', icon: 'a'.repeat(32) }, approximate_member_count: 41200 } : null);
process.env.SESSION_SECRET = 'test-secret-'.padEnd(48, 'x');

const { sessionCookie } = await import('../server/server.mjs');
const account = (await import('../server/account.mjs')).default;
const page = (await import('../server/profile-page.mjs')).default;
const avatar = (await import('../server/avatar.mjs')).default;
const auth = (await import('../server/auth.mjs')).default;

const ORIGIN = 'https://staffcard-test.netlify.app';
const cookieFor = (id) => sessionCookie(id).split(';')[0];
const req = (path, { method = 'GET', id, body, origin = ORIGIN, headers = {} } = {}) => new Request(ORIGIN + path, {
  method,
  headers: { ...(id ? { cookie: cookieFor(id) } : {}), ...(method !== 'GET' && origin ? { origin } : {}), ...(body && !(body instanceof Uint8Array) ? { 'content-type': 'application/json' } : {}), ...headers },
  body: body instanceof Uint8Array ? body : body ? JSON.stringify(body) : undefined,
});
const seedUser = (id, username) => mem.set(`users/${id}`, { data: JSON.stringify({ discordId: id, discordUsername: username, handle: null, status: 'draft', discordAvatar: null }) });

/* ---------- shared rules ---------- */
test('handles: DNS-safe, case-insensitive, reserved names blocked', () => {
  assert.equal(handleProblem('Nova'), null);
  assert.equal(handleProblem('nova-mods'), null);
  for (const bad of ['ab', 'a'.repeat(33), '-nova', 'nova-', 'no--va', 'no_va', 'nóva', 'www', 'API', 'support', 'admin']) assert.ok(handleProblem(bad), bad);
});

test('profileUrl is the single source for both modes', () => {
  assert.equal(profileUrl('Nova', { origin: ORIGIN }), `${ORIGIN}/u/nova`);
  assert.equal(profileUrl('Nova', { mode: 'subdomain', baseDomain: 'staffcard.example.com' }), 'https://nova.staffcard.example.com/');
});

test('content cleaning rejects unsafe links and enforces limits', () => {
  const { content, errors } = cleanContent({
    displayName: '  Nova  ', bio: 'x'.repeat(900), availability: 'hacker',
    specialties: ['Mod', 'mod', 'Events'], links: [{ label: 'x', url: 'javascript:alert(1)' }, { label: 'Site', url: 'https://nova.dev' }],
    roles: [{ server: 'Emberfall', role: 'Admin', start: '2026-06', end: '2026-01' }],
  });
  assert.equal(content.displayName, 'Nova');
  assert.equal(content.bio.length, 600);
  assert.equal(content.availability, 'open');
  assert.deepEqual(content.specialties, ['Mod', 'Events']);
  assert.equal(content.links.length, 1);
  assert.ok(errors.some((e) => e.includes('https://')));
  assert.ok(errors.some((e) => e.includes('before the start')));
});

test('card escapes member content and only shows StaffCard verification', () => {
  const html = renderCard({
    profile: { handle: 'nova', avatarUrl: '/a.png', content: { ...cleanContent({ displayName: '<img src=x onerror=alert(1)>', roles: [{ id: 'rabc123', server: 'S', role: 'R', start: '2026-01' }] }).content } },
    verification: { roles: {} },
  });
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('Unverified'));
  assert.ok(!html.includes('pc-pill'));
});

/* ---------- full flow ---------- */
test('sign-in config missing sends people back to /signup with a message', async () => {
  const r = await auth(req('/api/auth/login'), { params: { action: 'login' } });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /\/signup\?error=not_configured/);
});

test('sign-in with config redirects to Discord with state + identify scope', async () => {
  process.env.DISCORD_CLIENT_ID = '123'; process.env.DISCORD_CLIENT_SECRET = 'test';
  const r = await auth(req('/api/auth/login'), { params: { action: 'login' } });
  const loc = new URL(r.headers.get('location'));
  assert.equal(loc.host, 'discord.com');
  assert.equal(loc.searchParams.get('scope'), 'identify');
  assert.equal(loc.searchParams.get('redirect_uri'), `${ORIGIN}/api/auth/callback`);
  assert.match(r.headers.get('set-cookie'), /sc_oauth=.+HttpOnly/);
  const bad = await auth(req('/api/auth/callback?code=x&state=forged'), { params: { action: 'callback' } });
  assert.match(bad.headers.get('location'), /error=state/);
});

test('claim -> edit -> publish -> public page', async () => {
  seedUser('111111111111111111', 'Nova_Mods');
  seedUser('222222222222222222', 'copycat');
  const A = '111111111111111111', B = '222222222222222222';

  assert.equal((await account(req('/api/me'))).status, 401);
  const avail = await (await account(req('/api/handle?h=NoVa', { id: A }))).json();
  assert.equal(avail.available, true);
  assert.equal(avail.url, `${ORIGIN}/u/nova`);

  // cross-site write blocked
  assert.equal((await account(req('/api/handle', { method: 'POST', id: A, body: { handle: 'nova' }, origin: 'https://evil.example' }))).status, 403);

  assert.equal((await account(req('/api/handle', { method: 'POST', id: A, body: { handle: 'Nova' } }))).status, 200);
  assert.equal((await account(req('/api/handle', { method: 'POST', id: B, body: { handle: 'NOVA' } }))).status, 409, 'case-insensitive uniqueness');
  assert.equal((await account(req('/api/handle', { method: 'POST', id: A, body: { handle: 'other' } }))).status, 409, 'one handle per account');
  assert.equal((await account(req('/api/handle', { method: 'POST', id: B, body: { handle: 'admin' } }))).status, 422, 'reserved');

  // draft is not public
  assert.equal((await page(req('/u/nova'), { params: { handle: 'nova' } })).status, 404);

  const saved = await account(req('/api/profile', { method: 'PUT', id: A, body: { content: {
    displayName: 'nova', headline: 'Moderator', availability: 'open', specialties: ['Moderation'],
    roles: [{ id: 'rrole0001', server: 'Emberfall SMP', role: 'Admin', start: '2026-06', members: 41000, invite: 'good' }],
    links: [{ label: 'Site', url: 'https://example.com' }],
  } } }));
  assert.equal(saved.status, 200);

  // members can't fake verification through the content API
  mem.set(`verification/${A}`, { data: JSON.stringify({ roles: { rrole0001: 'verified' } }) });
  const pub = await account(req('/api/profile', { method: 'POST', id: A, body: { action: 'publish' } }));
  assert.equal(pub.status, 200);
  assert.equal((await pub.json()).user.status, 'published');

  const live = await page(req('/u/nova'), { params: { handle: 'nova' } });
  assert.equal(live.status, 200);
  const html = await live.text();
  assert.ok(html.includes('Emberfall SMP'));
  assert.ok(html.includes('1 of 1 verified'));
  assert.ok(html.includes(`<link rel="canonical" href="${ORIGIN}/u/nova">`));
  assert.ok(html.includes('class="badge-wrap"') && !html.includes('ly-strap') && html.includes(`data-share="${ORIGIN}/u/nova"`), 'public page is the badge card with a share link');

  const upper = await page(req('/u/Nova'), { params: { handle: 'Nova' } });
  assert.equal(upper.status, 301);
  assert.equal((await page(req('/u/www'), { params: { handle: 'www' } })).status, 404);

  // unpublish hides it again
  await account(req('/api/profile', { method: 'POST', id: A, body: { action: 'unpublish' } }));
  assert.equal((await page(req('/u/nova'), { params: { handle: 'nova' } })).status, 404);
});

test('onboarding creates the first draft and claims the handle in one step', async () => {
  const C = '333333333333333333', D = '444444444444444444';
  seedUser(C, 'Ember'); seedUser(D, 'thief');
  const post = (id, body) => account(req('/api/onboarding', { method: 'POST', id, body }));
  const good = {
    intent: 'staff', specialties: ['Moderation', 'Events'], availability: 'paid',
    role: { server: 'Kraken Network', role: 'Moderator', start: '2026-02', end: '', invite: 'discord.gg/good' },
    displayName: 'Ember', headline: 'Moderator', handle: 'Ember',
  };

  assert.equal((await post(C, { ...good, intent: 'nope' })).status, 422);
  assert.equal((await post(C, { ...good, specialties: [] })).status, 422);
  assert.equal((await post(C, { ...good, role: { server: 'X', role: '', start: '' } })).status, 422, 'half-filled role');
  assert.equal((await post(C, { ...good, handle: 'support' })).status, 422, 'reserved handle');

  const r = await post(C, good);
  assert.equal(r.status, 200);
  const me = await r.json();
  assert.equal(me.user.handle, 'ember');
  assert.equal(me.user.intent, 'staff');
  assert.equal(me.user.onboarded, true);
  assert.equal(me.user.status, 'draft', 'onboarding never publishes on its own');
  assert.equal(me.content.roles[0].server, 'Kraken Network');
  assert.equal(me.content.availability, 'paid');

  assert.equal((await post(D, { ...good, handle: 'EMBER' })).status, 409, 'handle already taken');
  // skipping the role is allowed
  assert.equal((await post(D, { ...good, handle: 'thief', role: null })).status, 200);

  const pub = await account(req('/api/profile', { method: 'POST', id: C, body: { action: 'publish' } }));
  assert.equal((await pub.json()).user.url, `${ORIGIN}/u/ember`);
  assert.equal((await page(req('/u/ember'), { params: { handle: 'ember' } })).status, 200);
});

test('card style is stored apart from content and only accepts known themes', async () => {
  const E = '555555555555555555';
  seedUser(E, 'stylish');
  const base = { intent: 'staff', specialties: ['Design'], availability: 'open', role: null, displayName: 'Sty', handle: 'stylish' };
  const r = await account(req('/api/onboarding', { method: 'POST', id: E, body: { ...base, theme: 'sunset' } }));
  assert.equal((await r.json()).appearance.theme, 'sunset');
  assert.equal(JSON.parse(mem.get(`appearance/${E}`).data).theme, 'sunset');
  assert.ok(!('theme' in JSON.parse(mem.get(`content/${E}`).data)), 'theme never lands in content');

  const me = await (await account(req('/api/me', { id: E }))).json();
  const bad = await account(req('/api/profile', { method: 'PUT', id: E, body: { content: me.content, appearance: { theme: '</style><script>' } } }));
  assert.equal((await bad.json()).appearance.theme, 'nebula', 'unknown theme falls back to the default');
  await account(req('/api/profile', { method: 'PUT', id: E, body: { content: me.content, appearance: { theme: 'ocean' } } }));
  await account(req('/api/profile', { method: 'POST', id: E, body: { action: 'publish' } }));
  const html = await (await page(req('/u/stylish'), { params: { handle: 'stylish' } })).text();
  assert.ok(html.includes('data-theme="ocean"'));
  assert.ok(html.includes('--t1:#38bdf8'));
});

test('avatar upload accepts real images only and bumps the version', async () => {
  const A = '111111111111111111';
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const ok = await avatar(req('/api/avatar', { method: 'POST', id: A, body: png, headers: { 'content-type': 'image/png' } }), { params: {} });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).avatarVersion, 1);
  const html = new TextEncoder().encode('<svg onload=alert(1)>');
  assert.equal((await avatar(req('/api/avatar', { method: 'POST', id: A, body: html }), { params: {} })).status, 415);
  const got = await avatar(req(`/api/avatar/${A}`), { params: { id: A } });
  assert.equal(got.headers.get('content-type'), 'image/png');
});

test('roles go to review, staff decide, edits re-open review', async () => {
  const admin = (await import('../server/admin.mjs')).default;
  const R = '666666666666666666', STAFF = '777777777777777777';
  process.env.STAFF_DISCORD_IDS = STAFF;
  seedUser(R, 'roley'); seedUser(STAFF, 'boss');
  const base = { intent: 'staff', specialties: ['Moderation'], availability: 'open', displayName: 'Roley', handle: 'roley',
    role: { server: 'Emberfall SMP', role: 'Admin', start: '2026-06', end: '', invite: 'https://discord.gg/good' } };
  const me = await (await account(req('/api/onboarding', { method: 'POST', id: R, body: base }))).json();
  const roleId = me.content.roles[0].id;
  assert.equal(me.verification.roles[roleId], 'in_review', 'new role is in review straight away');

  assert.equal((await admin(req('/api/admin/queue', { id: R }))).status, 403, 'members cannot see the queue');
  const q = await (await admin(req('/api/admin/queue', { id: STAFF }))).json();
  const item = q.roles.find((r) => r.ownerId === R);
  assert.ok(item && item.server === 'Emberfall SMP');

  assert.equal((await admin(req('/api/admin/review', { method: 'POST', id: R, body: { key: item.key, decision: 'approve' } }))).status, 403);
  assert.equal((await admin(req('/api/admin/review', { method: 'POST', id: STAFF, body: { key: item.key, decision: 'approve' } }))).status, 200);
  assert.equal((await admin(req('/api/admin/review', { method: 'POST', id: STAFF, body: { key: item.key, decision: 'approve' } }))).status, 409, 'already handled');

  let cur = await (await account(req('/api/me', { id: R }))).json();
  assert.equal(cur.verification.roles[roleId], 'verified');
  // saving without changing the role keeps it verified
  cur = await (await account(req('/api/profile', { method: 'PUT', id: R, body: { content: { ...cur.content, bio: 'hello there' } } }))).json();
  assert.equal(cur.verification.roles[roleId], 'verified');
  // editing the role sends it back to review
  const edited = { ...cur.content, roles: [{ ...cur.content.roles[0], role: 'Owner' }] };
  cur = await (await account(req('/api/profile', { method: 'PUT', id: R, body: { content: edited } }))).json();
  assert.equal(cur.verification.roles[roleId], 'in_review', 'edited role loses its badge until re-checked');
  // a member can't sneak verification in through the content API
  cur = await (await account(req('/api/profile', { method: 'PUT', id: R, body: { content: edited, verification: { roles: { [roleId]: 'verified' } } } }))).json();
  assert.equal(cur.verification.roles[roleId], 'in_review');
});

test('vouching: sign-in, no self vouch, one per card, review before it counts', async () => {
  const vouch = (await import('../server/vouch.mjs')).default;
  const admin = (await import('../server/admin.mjs')).default;
  const T = '881111111111111111', A = '882222222222222222', STAFF = '777777777777777777';
  process.env.STAFF_DISCORD_IDS = STAFF;
  seedUser(T, 'target'); seedUser(A, 'author');
  await account(req('/api/onboarding', { method: 'POST', id: T, body: { intent: 'staff', specialties: ['Events'], availability: 'open', displayName: 'Tara', handle: 'tara', role: null } }));
  const good = { handle: 'tara', rating: 5, text: 'Ran our whole summer event and kept every channel calm.' };

  assert.equal((await vouch(req('/api/vouch', { method: 'POST', id: A, body: good }))).status, 404, 'drafts cannot be vouched for');
  await account(req('/api/profile', { method: 'POST', id: T, body: { action: 'publish' } }));

  assert.equal((await vouch(req('/api/vouch', { method: 'POST', body: good }))).status, 401, 'must be signed in');
  assert.equal((await vouch(req('/api/vouch', { method: 'POST', id: T, body: good }))).status, 403, 'no self vouch');
  assert.equal((await vouch(req('/api/vouch', { method: 'POST', id: A, body: { ...good, text: 'too short' } }))).status, 422);
  assert.equal((await vouch(req('/api/vouch', { method: 'POST', id: A, body: { ...good, rating: 9 } }))).status, 422);
  assert.equal((await vouch(req('/api/vouch', { method: 'POST', id: A, body: good, origin: 'https://evil.example' }))).status, 403);
  assert.equal((await vouch(req('/api/vouch', { method: 'POST', id: A, body: good }))).status, 200);
  assert.equal((await vouch(req('/api/vouch', { method: 'POST', id: A, body: good }))).status, 409, 'one per card');
  assert.equal((await (await vouch(req('/api/vouch?handle=tara', { id: A }))).json()).reason, 'already');

  let html = await (await page(req('/u/tara'), { params: { handle: 'tara' } })).text();
  assert.ok(!html.includes('Ran our whole summer event'), 'pending vouch is not public');

  const q = await (await admin(req('/api/admin/queue', { id: STAFF }))).json();
  const item = q.vouches.find((v) => v.targetId === T);
  assert.equal(item.rating, 5);
  await admin(req('/api/admin/review', { method: 'POST', id: STAFF, body: { key: item.key, decision: 'approve' } }));
  html = await (await page(req('/u/tara'), { params: { handle: 'tara' } })).text();
  assert.ok(html.includes('Ran our whole summer event'), 'approved vouch shows');
  assert.ok(html.includes('5.0'), 'rating appears');
});

test('role dates: month, or month with an optional day', async () => {
  const { cleanContent: clean, fmtMonth } = await import('../public/js/shared.mjs');
  const one = (start, end) => clean({ displayName: 'x', roles: [{ server: 'S', role: 'R', start, end }] });
  assert.equal(one('2026-02', '').content.roles[0].start, '2026-02');
  assert.equal(one('2026-02-20', '').content.roles[0].start, '2026-02-20');
  assert.equal(one('2026-02-31', '').content.roles[0].start, '', 'impossible day rejected');
  assert.deepEqual(one('2026-02-20', '2026-02').errors, [], 'month-only end covers the whole month');
  assert.equal(one('2026-02-20', '2026-02-10').errors.length, 1);
  assert.equal(fmtMonth('2026-02-20'), '20 Feb 2026');
  assert.equal(fmtMonth('2026-02'), 'Feb 2026');
});

test('sitemap lists published cards only, pages carry anti-framing headers', async () => {
  const sitemap = (await import('../server/sitemap.mjs')).default;
  const xml = await (await sitemap(req('/sitemap.xml'))).text();
  assert.ok(xml.includes(`${ORIGIN}/privacy/`));
  assert.ok(xml.includes(`${ORIGIN}/u/tara`), 'published card listed');
  assert.ok(!xml.includes('/u/roley'), 'draft card not listed');
  const res = await page(req('/u/tara'), { params: { handle: 'tara' } });
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('likes: sign-in needed, one per person, not on your own card, can be taken back', async () => {
  const like = (await import('../server/like.mjs')).default;
  const L = '9100000000000000001', M = '9100000000000000002';
  seedUser(L, 'liker'); seedUser(M, 'liker2');
  const get = async (id) => (await like(req('/api/like?handle=tara', { id }))).json();
  const post = (id, body) => like(req('/api/like', { method: 'POST', id, body: { handle: 'tara', ...body } }));
  const start = (await get()).count;
  assert.equal((await get()).signedIn, false);
  assert.equal((await post(null, {})).status, 401, 'signed out');
  assert.equal((await post(L, {})).status, 200);
  assert.equal((await post(L, {})).status, 200, 'liking again is fine');
  assert.equal((await get(L)).count, start + 1, 'still counted once');
  assert.equal((await get(L)).liked, true);
  await post(M, {});
  assert.equal((await get()).count, start + 2);
  const owner = JSON.parse(mem.get('handles/tara').data).discordId;
  assert.equal((await post(owner, {})).status, 403, 'no liking your own card');
  assert.equal((await get(owner)).self, true);
  assert.equal((await (await post(M, { like: false })).json()).count, start + 1, 'unlike');
  const html = await (await page(req('/u/tara'), { params: { handle: 'tara' } })).text();
  assert.match(html, new RegExp(`id="likeCount">${start + 1}<`), 'count on the public page');
  const cross = await like(new Request(ORIGIN + '/api/like', { method: 'POST', headers: { cookie: cookieFor(L), origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"handle":"tara"}' }));
  assert.equal(cross.status, 403, 'cross-site blocked');
});

test('delete account: needs confirmation, removes the card and what it wrote elsewhere', async () => {
  const like = (await import('../server/like.mjs')).default;
  const vouch = (await import('../server/vouch.mjs')).default;
  const { deleteAccount } = await import('../server/delete-account.mjs');
  const D = '9200000000000000001';
  seedUser(D, 'leaver');
  await account(req('/api/handle', { method: 'POST', id: D, body: { handle: 'leaver' } }));
  await account(req('/api/profile', { method: 'PUT', id: D, body: { content: { displayName: 'Leaver', roles: [] } } }));
  await account(req('/api/profile', { method: 'POST', id: D, body: { action: 'publish' } }));
  // D likes Tara and leaves her a vouch; someone likes D.
  await like(req('/api/like', { method: 'POST', id: D, body: { handle: 'tara' } }));
  await like(req('/api/like', { method: 'POST', id: '9100000000000000001', body: { handle: 'leaver' } }));
  const tara = JSON.parse(mem.get('handles/tara').data).discordId;
  const tv = JSON.parse(mem.get(`vouches/${tara}`).data);
  mem.set(`vouches/${tara}`, { data: JSON.stringify({ ...tv, approved: [...tv.approved, { id: 'vx', authorId: D, rating: 5, text: 'Great to work with' }] }) });
  await vouch(req('/api/vouch', { method: 'POST', id: D, body: { handle: 'tara', rating: 4, text: 'Another vouch that waits in the queue' } }));
  const taraLikes = (await (await like(req('/api/like?handle=tara'))).json()).count;

  assert.equal((await account(req('/api/me', { method: 'DELETE', id: D, body: {} }))).status, 400, 'needs confirm');
  const res = await account(req('/api/me', { method: 'DELETE', id: D, body: { confirm: 'delete' } }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get('set-cookie'), /sc_session=;/, 'signed out');

  for (const k of [`users/${D}`, `content/${D}`, `appearance/${D}`, 'handles/leaver', `likesby/${D}:${tara}`, `likes/${tara}:${D}`, `likes/${D}:9100000000000000001`]) assert.ok(!mem.has(k), k);
  assert.ok(!JSON.parse(mem.get(`vouches/${tara}`).data).approved.some((v) => v.authorId === D), 'their vouch left Tara\'s card');
  assert.ok(![...mem.keys()].some((k) => k.startsWith('queue/') && JSON.parse(mem.get(k).data).authorId === D), 'pending vouch removed');
  assert.equal((await (await like(req('/api/like?handle=tara'))).json()).count, taraLikes - 1, 'their like is gone');
  assert.equal((await page(req('/u/leaver'), { params: { handle: 'leaver' } })).status, 404, 'card gone');
  assert.equal((await account(req('/api/me', { id: D }))).status, 401);
  assert.equal(typeof deleteAccount, 'function');
});
