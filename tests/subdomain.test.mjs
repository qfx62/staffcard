// Cards on their own subdomain (nova.staffcard.me): the worker's routing, the card page, and the API access
// the card page needs on the main site.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { route } from '../subdomain-worker/index.js';
import { cardOrigin } from '../functions/_middleware.js';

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
process.env.CANONICAL_HOST = 'staffcard.me';
process.env.PUBLIC_ORIGIN = 'https://staffcard.me';
process.env.PROFILE_URL_MODE = 'subdomain';
process.env.STAFFCARD_BASE_DOMAIN = 'staffcard.me';

const { sessionCookie, sameOrigin } = await import('../server/server.mjs');
const account = (await import('../server/account.mjs')).default;
const like = (await import('../server/like.mjs')).default;
const page = (await import('../server/profile-page.mjs')).default;

const ORIGIN = 'https://staffcard.me';
const api = (handler, path, { method = 'GET', id, body, origin = ORIGIN } = {}) => handler(new Request(ORIGIN + path, {
  method,
  headers: { ...(id ? { cookie: sessionCookie(id).split(';')[0] } : {}), ...(method !== 'GET' ? { origin, 'content-type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined,
}), { params: {} });

test('setup: a published card', async () => {
  mem.set('users/500', { data: JSON.stringify({ discordId: '500', discordUsername: 'nova', handle: null, status: 'draft', createdAt: new Date().toISOString() }) });
  assert.equal((await api(account, '/api/handle', { method: 'POST', id: '500', body: { handle: 'nova' } })).status, 200);
  const content = { displayName: 'Nova', headline: 'Moderator', bio: 'I moderate big Discord servers and like it a lot.', availability: 'open', specialties: [], links: [], roles: [] };
  assert.equal((await api(account, '/api/profile', { method: 'PUT', id: '500', body: { content } })).status, 200);
  assert.equal((await api(account, '/api/profile', { method: 'POST', id: '500', body: { action: 'publish' } })).status, 200);
});

test('worker: the card on its subdomain, everything else on the main site', () => {
  const r = (u) => route(new Request(u), 'staffcard.me');
  assert.deepEqual(r('https://nova.staffcard.me/'), { card: 'nova' });
  assert.deepEqual(r('https://nova.staffcard.me/?ref=x'), { card: 'nova' });
  assert.deepEqual(r('https://nova.staffcard.me/robots.txt'), { robots: true });
  assert.deepEqual(r('https://nova.staffcard.me/css/app.css'), { redirect: 'https://staffcard.me/css/app.css' });
  assert.deepEqual(r('https://www.staffcard.me/explore/?tab=staff'), { redirect: 'https://staffcard.me/explore/?tab=staff' });
  assert.deepEqual(r('https://a.b.staffcard.me/'), { redirect: 'https://staffcard.me/' });
  assert.deepEqual(r('https://-bad.staffcard.me/'), { redirect: 'https://staffcard.me/' });
});

test('old card links move to the subdomain; the worker gets the page with the main site as base', async () => {
  const old = await page(new Request(`${ORIGIN}/u/nova`), { params: { handle: 'nova' } });
  assert.equal(old.status, 301);
  assert.equal(old.headers.get('location'), 'https://nova.staffcard.me/');

  const res = await page(new Request(`${ORIGIN}/u/nova`, { headers: { 'x-staffcard-card': 'nova' } }), { params: { handle: 'nova' } });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<base href="https:\/\/staffcard\.me\/">/);
  assert.match(html, /<link rel="canonical" href="https:\/\/nova\.staffcard\.me\/">/);
  assert.match(res.headers.get('content-security-policy'), /base-uri https:\/\/staffcard\.me;/);

  // The header for another handle doesn't unlock the page; unknown cards are a 404 with the base set.
  assert.equal((await page(new Request(`${ORIGIN}/u/nova`, { headers: { 'x-staffcard-card': 'other' } }), { params: { handle: 'nova' } })).status, 301);
  const missing = await page(new Request(`${ORIGIN}/u/ghost`, { headers: { 'x-staffcard-card': 'ghost' } }), { params: { handle: 'ghost' } });
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<base href="https:\/\/staffcard\.me\/">/);
});

test('card subdomains may call like, vouch and report on the main site, nothing else and no one else', () => {
  const r = (path, origin, method = 'POST') => new Request(ORIGIN + path, { method, headers: { origin } });
  assert.equal(cardOrigin(r('/api/like', 'https://nova.staffcard.me'), 'staffcard.me'), 'https://nova.staffcard.me');
  assert.equal(cardOrigin(r('/api/vouch', 'https://nova.staffcard.me', 'OPTIONS'), 'staffcard.me'), 'https://nova.staffcard.me');
  assert.equal(cardOrigin(r('/api/report', 'https://nova.staffcard.me'), 'staffcard.me'), 'https://nova.staffcard.me');
  assert.equal(cardOrigin(r('/api/admin/review', 'https://nova.staffcard.me'), 'staffcard.me'), null);
  assert.equal(cardOrigin(r('/api/like', 'https://evil.com'), 'staffcard.me'), null);
  assert.equal(cardOrigin(r('/api/like', 'https://nova.staffcard.me.evil.com'), 'staffcard.me'), null);
  assert.equal(cardOrigin(r('/api/like', 'http://nova.staffcard.me'), 'staffcard.me'), null);
  assert.equal(cardOrigin(r('/api/like', 'https://www.staffcard.me'), 'staffcard.me'), null);
  assert.equal(cardOrigin(r('/api/like', 'https://nova.staffcard.me'), ''), null);

  const w = (origin) => new Request(`${ORIGIN}/api/like`, { method: 'POST', headers: { origin } });
  assert.equal(sameOrigin(w('https://nova.staffcard.me')), true);
  assert.equal(sameOrigin(w('https://staffcard.me')), true);
  assert.equal(sameOrigin(w('https://nova.staffcard.me.evil.com')), false);
  assert.equal(sameOrigin(w('https://evil.com')), false);
});

test('a like sent from the card subdomain counts', async () => {
  mem.set('users/501', { data: JSON.stringify({ discordId: '501', discordUsername: 'fan', handle: null, status: 'draft', createdAt: new Date().toISOString() }) });
  const r = await api(like, '/api/like', { method: 'POST', id: '501', origin: 'https://nova.staffcard.me', body: { handle: 'nova', like: true } });
  assert.equal(r.status, 200);
  const blocked = await api(like, '/api/like', { method: 'POST', id: '501', origin: 'https://evil.com', body: { handle: 'nova', like: true } });
  assert.equal(blocked.status, 403);
});

test('admin.staffcard.me: the worker serves the dashboard, staffcard.me/admin/ forwards there', async () => {
  const { adminRedirect } = await import('../functions/_middleware.js');
  const r = (u) => route(new Request(u), 'staffcard.me');
  assert.deepEqual(r('https://admin.staffcard.me/'), { admin: true });
  assert.deepEqual(r('https://admin.staffcard.me/robots.txt'), { robots: 'none' });
  assert.deepEqual(r('https://admin.staffcard.me/css/admin.css'), { redirect: 'https://staffcard.me/css/admin.css' });

  const go = (u, headers = {}) => adminRedirect(new Request(u, { headers }), 'staffcard.me');
  assert.equal(go('https://staffcard.me/admin/').headers.get('location'), 'https://admin.staffcard.me/');
  assert.equal(go('https://staffcard.me/admin').status, 301);
  assert.equal(go('https://staffcard.me/admin/', { 'x-staffcard-admin': '1' }), null); // the worker fetching the page
  assert.equal(go('https://staffcard.me/admin/x'), null);
  assert.equal(go('https://staffcard.me/api/admin/me'), null);
  assert.equal(adminRedirect(new Request('https://staffcard.me/admin/'), ''), null);
});

test('only admin.staffcard.me may call the admin API from another origin', () => {
  const r = (path, origin) => cardOrigin(new Request(ORIGIN + path, { method: 'POST', headers: { origin } }), 'staffcard.me');
  assert.equal(r('/api/admin/queue', 'https://admin.staffcard.me'), 'https://admin.staffcard.me');
  assert.equal(r('/api/admin/queue', 'https://nova.staffcard.me'), null);
  assert.equal(r('/api/admin/queue', 'https://admin.staffcard.me.evil.com'), null);
  assert.equal(r('/api/account', 'https://admin.staffcard.me'), null);
});
