// Bot API: auth, cards, Discord vouches (same rules as the web), staff review, event feed, hiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const mem = new Map();
globalThis.__staffcardTestStore = {
  async get(k, { type } = {}) { if (!mem.has(k)) return null; const v = mem.get(k).data; return type === 'json' ? JSON.parse(v) : v; },
  async getWithMetadata(k) { return mem.has(k) ? mem.get(k) : null; },
  async set(k, data, { metadata, onlyIfNew } = {}) { if (onlyIfNew && mem.has(k)) return { modified: false }; mem.set(k, { data, metadata }); return { modified: true }; },
  async setJSON(k, v, o = {}) { return this.set(k, JSON.stringify(v), o); },
  async delete(k) { mem.delete(k); },
  async list(prefix, { after = null, limit = 200 } = {}) {
    let rows = [...mem.entries()].filter(([k]) => k.startsWith(prefix));
    if (after) rows = rows.filter(([k]) => k > after).sort(([a], [b]) => (a < b ? -1 : 1));
    return rows.slice(0, limit).map(([key, v]) => ({ key, value: JSON.parse(v.data) }));
  },
  async lastKey(prefix) { return [...mem.keys()].filter((k) => k.startsWith(prefix)).sort().pop() || null; },
};
const KEY = 'k'.repeat(40);
process.env.BOT_API_KEY = KEY;
process.env.SESSION_SECRET = 's'.repeat(48);
process.env.STAFF_DISCORD_IDS = '900000000000000009';

const bot = (await import('../server/bot-api.mjs')).default;
const ORIGIN = 'https://staffcard.pages.dev';
const call = async (action, { method = 'GET', query = '', body, key = KEY } = {}) => {
  const res = await bot(new Request(`${ORIGIN}/api/bot/${action}${query}`, {
    method, headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }), { params: { action } });
  return { status: res.status, data: await res.json() };
};
const put = (k, v) => mem.set(k, { data: JSON.stringify(v) });
const NOVA = '900000000000000001', FAN = '900000000000000002', STAFF = '900000000000000009', DRAFT = '900000000000000003';
put(`users/${NOVA}`, { discordId: NOVA, discordUsername: 'nova', handle: 'nova', status: 'published' });
put(`handles/nova`, { discordId: NOVA, handle: 'nova' });
put(`content/${NOVA}`, { displayName: 'Nova', headline: 'Moderator', bio: 'hi', availability: 'open', specialties: ['Moderation'], links: [],
  roles: [{ id: 'rrole0001', server: 'Emberfall', role: 'Admin', start: '2026-01', end: '', members: null, summary: '' }], avatar: 'discord', avatarVersion: 0 });
put(`verification/${NOVA}`, { roles: { rrole0001: 'verified' } });
put(`vouches/${NOVA}`, { approved: [{ id: 'a', author: 'Bob', rating: 5, text: 'great', date: '2026-01-01' }, { id: 'b', author: 'Old', rating: 1, text: 'old', imported: true }] });
put(`appearance/${NOVA}`, { layoutVersion: 1, theme: 'sunset' });
put(`users/${DRAFT}`, { discordId: DRAFT, handle: 'drafty', status: 'draft' });
put(`content/${DRAFT}`, { displayName: 'Secret', bio: 'private draft', roles: [], specialties: [], links: [] });

test('requires the bot key', async () => {
  assert.equal((await call('card', { query: `?discord_id=${NOVA}`, key: null })).status, 401);
  assert.equal((await call('card', { query: `?discord_id=${NOVA}`, key: 'x'.repeat(40) })).status, 401);
});

test('card summary: theme, verified roles, rating ignores imported vouches; drafts stay private', async () => {
  const { data } = await call('card', { query: `?discord_id=${NOVA}` });
  assert.equal(data.handle, 'nova');
  assert.equal(data.url, `${ORIGIN}/u/nova`);
  assert.equal(data.theme.key, 'sunset');
  assert.equal(data.verifiedRoles, 1);
  assert.equal(data.vouches.count, 1); assert.equal(data.vouches.rating, 5);
  assert.equal((await call('card', { query: '?handle=NOVA' })).data.discordId, NOVA);
  const draft = (await call('card', { query: `?discord_id=${DRAFT}` })).data;
  assert.deepEqual(Object.keys(draft).sort(), ['discordId', 'found', 'handle', 'published']);
  assert.equal((await call('card', { query: '?discord_id=12345678' })).data.found, false);
});

test('Discord vouches follow the website rules and show up in the event feed', async () => {
  const start = (await call('events')).data.cursor;
  const v = { target_discord_id: NOVA, author_discord_id: FAN, author_name: 'Fan', rating: 5, text: 'Handled our whole event, super calm and fair.' };
  assert.equal((await call('vouch', { method: 'POST', body: v })).status, 200);
  assert.equal((await call('vouch', { method: 'POST', body: v })).status, 409, 'one per card');
  assert.equal((await call('vouch', { method: 'POST', body: { ...v, author_discord_id: NOVA } })).status, 403, 'no self vouch');
  assert.equal((await call('vouch', { method: 'POST', body: { ...v, author_discord_id: '900000000000000077', text: 'short' } })).status, 422);
  assert.equal((await call('vouch', { method: 'POST', body: { ...v, target_discord_id: DRAFT, author_discord_id: '900000000000000078' } })).status, 404, 'drafts cannot be vouched for');

  const queue = (await call('queue')).data.items;
  const item = queue.find((i) => i.kind === 'vouch' && i.authorId === FAN);
  assert.equal(item.source, 'discord');
  assert.equal((await call('review', { method: 'POST', body: { key: item.key, decision: 'approve', staff_discord_id: FAN } })).status, 403, 'members cannot review');
  assert.equal((await call('review', { method: 'POST', body: { key: item.key, decision: 'approve', staff_discord_id: STAFF } })).status, 403, 'not even staff: reviews happen on the dashboard');
  const { decide } = await import('../server/review.mjs');
  assert.equal((await decide(item.key, 'approve', '', STAFF)).ok, true);

  const feed = (await call('events', { query: `?after=${encodeURIComponent(start)}` })).data;
  assert.deepEqual(feed.events.map((e) => e.type), ['vouch_submitted', 'vouch_approved']);
  assert.equal(feed.events[1].targetId, NOVA);
  assert.equal(feed.events[1].key, item.key, 'decisions carry the queue key so Discord can update its message');
  assert.equal((await call('events', { query: `?after=${encodeURIComponent(feed.cursor)}` })).data.events.length, 0, 'cursor moves forward');
  assert.equal((await call('card', { query: `?discord_id=${NOVA}` })).data.vouches.count, 2);
  const spot = (await call('spotlight')).data;
  assert.equal(spot.mostVouched[0].card.handle, 'nova');
});

test('members, stats and hiring', async () => {
  const members = (await call('members')).data.members;
  assert.deepEqual(members, [{ discordId: NOVA, handle: 'nova', verifiedRoles: 1 }], 'drafts are not members');
  const stats = (await call('stats')).data;
  assert.equal(stats.cards, 1); assert.equal(stats.verifiedRoles, 1);

  const { data: { job } } = await call('job', { method: 'POST', body: { guild_id: '900000000000000100', owner_discord_id: FAN, title: 'Moderator', description: 'Help us' } });
  assert.equal((await call('apply', { method: 'POST', body: { job_id: job.id, applicant_discord_id: DRAFT } })).data.needsCard, true);
  const ok = (await call('apply', { method: 'POST', body: { job_id: job.id, applicant_discord_id: NOVA } })).data;
  assert.equal(ok.card.handle, 'nova'); assert.equal(ok.job.applicants, 1);
  assert.equal((await call('apply', { method: 'POST', body: { job_id: job.id, applicant_discord_id: NOVA } })).status, 409);
  assert.equal((await call('apply', { method: 'POST', body: { job_id: job.id, applicant_discord_id: FAN } })).status, 403, 'not your own job');
  assert.equal((await call('close-job', { method: 'POST', body: { job_id: job.id, by_discord_id: NOVA } })).status, 403);
  assert.equal((await call('close-job', { method: 'POST', body: { job_id: job.id, by_discord_id: FAN } })).status, 200);
  assert.equal((await call('apply', { method: 'POST', body: { job_id: job.id, applicant_discord_id: '900000000000000005' } })).status, 409, 'closed');
});
