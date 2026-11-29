// API for the StaffCard Discord bot: /api/bot/<action>
// Auth: "Authorization: Bearer <BOT_API_KEY>" (Cloudflare secret). Only the bot has this key.
//
//   GET  card?discord_id=|handle=           card summary for Components v2 cards
//   POST vouch {target_discord_id|handle, author_discord_id, author_name, rating, text}
//   GET  queue                              roles + vouches waiting for review
//   POST review {key, decision, note, staff_discord_id}   (staff only, checked here)
//   GET  events?after=<cursor>&limit=        timeline for DMs, logs, auto roles (no cursor: returns the current one)
//   GET  members                            published cards: discord id, handle, verified role count
//   GET  spotlight                          most vouched this week + newly verified
//   GET  stats                              totals
//   POST job {guild_id, channel_id, owner_discord_id, server_name, title, description, requirements}
//   GET  job?id=                            a job and its applicant count
//   POST apply {job_id, applicant_discord_id}   one application per person per job
import { timingSafeEqual } from 'node:crypto';
import { AVAILABILITY, THEMES, cleanAppearance, mainRole } from '../public/js/shared.mjs';
import { decide, isStaff } from './review.mjs';
import { SECURITY_HEADERS, avatarUrl, env, fail, json, loadAccount, randomToken, siteConfig, store, urlFor } from './server.mjs';
import { withAuthors } from './vouch-authors.mjs';
import { findTarget, submitVouch } from './vouch.mjs';

const isId = (v) => /^\d{5,25}$/.test(String(v || ''));
const str = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const longStr = (v, max) => String(v ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

function authorized(req) {
  const key = env('BOT_API_KEY');
  const got = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!key || key.length < 32 || !got) return false;
  const a = Buffer.from(got), b = Buffer.from(key);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Everything a bot needs to draw a card, without private data (no drafts' content, no notes). */
const vouchOut = (v) => ({ author: v.author, authorHandle: v.authorHandle || null, username: v.username || null, avatar: v.avatar || null,
  rating: v.rating, text: v.text, imported: !!v.imported, date: v.date });

/** `withVouchAuthors`: the approved list after withAuthors() (adds names + avatars and the full list). */
export function cardSummary(acc, req, withVouchAuthors = null) {
  const { origin } = siteConfig(req);
  const c = acc.content, states = acc.verification?.roles || {};
  const all = Array.isArray(acc.vouches?.approved) ? acc.vouches.approved : [];
  const ordered = (list) => [...list.filter((v) => !v.imported), ...list.filter((v) => v.imported)];
  const counted = all.filter((v) => !v.imported);
  const rating = counted.length ? Math.round((counted.reduce((s, v) => s + (+v.rating || 0), 0) / counted.length) * 10) / 10 : null;
  const theme = THEMES[cleanAppearance(acc.appearance).theme];
  const av = AVAILABILITY[c.availability] || AVAILABILITY.open;
  const img = avatarUrl(acc.user, c, origin);
  return {
    found: true,
    published: acc.user.status === 'published',
    discordId: acc.user.discordId,
    handle: acc.user.handle,
    url: acc.user.handle ? urlFor(acc.user.handle, req) : null,
    displayName: c.displayName,
    headline: c.headline,
    mainRole: mainRole(c),
    bio: c.bio,
    availability: { key: c.availability, label: av.label },
    avatarUrl: img.startsWith('http') ? img : origin + img,
    theme: { key: cleanAppearance(acc.appearance).theme, from: theme.from, via: theme.via, to: theme.to },
    specialties: c.specialties,
    links: c.links,
    roles: c.roles.map((r) => ({ server: r.server, role: r.role, start: r.start, end: r.end, members: r.members || null,
      summary: r.summary || '', state: states[r.id] || 'none', hasLogo: !!r.logo,
      logoUrl: `${origin}${r.logo ? `/api/server-logo/${r.logo}` : '/logo.png'}` })),
    verifiedRoles: c.roles.filter((r) => states[r.id] === 'verified').length,
    vouches: { count: counted.length, imported: all.length - counted.length, rating,
      recent: ordered(withVouchAuthors || all).slice(0, 3).map(vouchOut),
      ...(withVouchAuthors ? { all: ordered(withVouchAuthors).map(vouchOut) } : {}) },
  };
}

async function readJson(req) {
  if (+(req.headers.get('content-length') || 0) > 16_000) return null;
  try { return await req.json(); } catch { return null; }
}

async function allCards() {
  const users = await store().list('users/', { limit: 10000 });
  return users.map((u) => u.value).filter((u) => u?.status === 'published' && u.handle);
}

export default async (req, context) => {
  if (!authorized(req)) return fail(401, 'Bot key missing or wrong.');
  const action = context.params.action;
  const url = new URL(req.url);
  const q = (k) => url.searchParams.get(k);
  const s = store();
  const method = req.method;

  /* ---- cards ---- */
  if (action === 'card' && method === 'GET') {
    const id = q('discord_id');
    let acc = null;
    if (isId(id)) acc = await loadAccount(id);
    else if (q('handle')) { const t = await findTarget({ handle: q('handle') }); acc = t?.acc || null; }
    if (!acc) return json({ found: false });
    // Drafts are only described as "not published" (their content stays private).
    if (acc.user.status !== 'published') return json({ found: true, published: false, discordId: acc.user.discordId, handle: acc.user.handle });
    return json(cardSummary(acc, req, await withAuthors(acc.vouches?.approved, siteConfig(req).origin, 60)));
  }

  if (action === 'members' && method === 'GET') {
    const out = [];
    for (const u of await allCards()) {
      const v = await s.get(`verification/${u.discordId}`, { type: 'json' });
      out.push({ discordId: u.discordId, handle: u.handle, verifiedRoles: Object.values(v?.roles || {}).filter((x) => x === 'verified').length });
    }
    return json({ members: out });
  }

  if (action === 'stats' && method === 'GET') {
    const cards = await allCards();
    const vouchRecs = await s.list('vouches/', { limit: 10000 });
    const verRecs = await s.list('verification/', { limit: 10000 });
    return json({
      cards: cards.length,
      vouches: vouchRecs.reduce((n, r) => n + (r.value.approved || []).filter((v) => !v.imported).length, 0),
      verifiedRoles: verRecs.reduce((n, r) => n + Object.values(r.value.roles || {}).filter((x) => x === 'verified').length, 0),
    });
  }

  /* ---- vouches ---- */
  if (action === 'vouch' && method === 'POST') {
    const b = await readJson(req);
    if (!b || !isId(b.author_discord_id)) return fail(400, 'Missing the author.');
    const target = await findTarget({ handle: b.handle, discordId: b.target_discord_id });
    const r = await submitVouch({ target, authorId: String(b.author_discord_id), authorName: str(b.author_name, 64), authorUsername: str(b.author_username, 40), authorAvatar: b.author_avatar, rating: b.rating, text: b.text, source: 'discord' });
    return r.ok ? json({ ok: true, message: r.message, handle: target.h }) : fail(r.status, r.error);
  }

  /* ---- review queue (staff) ---- */
  if (action === 'queue' && method === 'GET') {
    const items = await s.list('queue/');
    const link = (v) => ({ ...v, url: v.handle || v.targetHandle ? urlFor(v.handle || v.targetHandle, req) : null });
    return json({ items: items.map((i) => ({ key: i.key, ...link(i.value) })) });
  }
  if (action === 'review' && method === 'POST') {
    const b = await readJson(req);
    if (!b || !isStaff(String(b.staff_discord_id || ''))) return fail(403, 'Only StaffCard staff can review.');
    if (!['approve', 'reject'].includes(b.decision)) return fail(400, 'Choose approve or reject.');
    const r = await decide(String(b.key || ''), b.decision, str(b.note, 300), String(b.staff_discord_id));
    return r.ok ? json({ ok: true }) : fail(409, r.error);
  }

  /* ---- event feed ---- */
  if (action === 'events' && method === 'GET') {
    const after = q('after');
    if (!after) return json({ events: [], cursor: (await s.lastKey('events/')) || 'events/0' });
    if (!/^events\/[0-9a-zA-Z-]+$/.test(after)) return fail(400, 'Bad cursor.');
    const limit = Math.min(200, Math.max(1, +q('limit') || 100));
    const rows = await s.list('events/', { after, limit });
    return json({ events: rows.map((r) => ({ id: r.key, ...r.value })), cursor: rows.length ? rows[rows.length - 1].key : after });
  }

  /* ---- spotlight ---- */
  if (action === 'spotlight' && method === 'GET') {
    const since = `events/${String(Date.now() - 7 * 864e5).padStart(13, '0')}`;
    const rows = await s.list('events/', { after: since, limit: 5000 });
    const vouchCount = new Map(), verified = [];
    for (const { value: e } of rows) {
      if (e.type === 'vouch_approved') vouchCount.set(e.targetId, (vouchCount.get(e.targetId) || 0) + 1);
      if (e.type === 'role_verified' && !verified.some((v) => v.ownerId === e.ownerId)) verified.push(e);
    }
    const top = [...vouchCount].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const summarize = async (id) => { const acc = await loadAccount(id); return acc?.user.status === 'published' ? cardSummary(acc, req) : null; };
    return json({
      mostVouched: (await Promise.all(top.map(async ([id, n]) => ({ week: n, card: await summarize(id) })))).filter((x) => x.card),
      newlyVerified: (await Promise.all(verified.slice(0, 3).map(async (e) => ({ server: e.server, role: e.role, card: await summarize(e.ownerId) })))).filter((x) => x.card),
    });
  }

  /* ---- hiring ---- */
  if (action === 'job' && method === 'POST') {
    const b = await readJson(req);
    if (!b || !isId(b.owner_discord_id) || !isId(b.guild_id)) return fail(400, 'Missing the server or owner.');
    const title = str(b.title, 80);
    if (title.length < 3) return fail(422, 'Give the position a title.');
    const id = `j${Date.now().toString(36)}${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    const job = { id, guildId: String(b.guild_id), channelId: String(b.channel_id || ''), ownerId: String(b.owner_discord_id),
      serverName: str(b.server_name, 80), title, description: longStr(b.description, 1500), requirements: longStr(b.requirements, 800),
      status: 'open', applicants: 0, createdAt: new Date().toISOString() };
    await s.setJSON(`jobs/${id}`, job);
    return json({ ok: true, job });
  }
  if (action === 'job' && method === 'GET') {
    const job = /^j[a-z0-9]{4,30}$/.test(q('id') || '') ? await s.get(`jobs/${q('id')}`, { type: 'json' }) : null;
    return job ? json({ job }) : fail(404, 'Position not found.');
  }
  if (action === 'apply' && method === 'POST') {
    const b = await readJson(req);
    const jobId = String(b?.job_id || '');
    if (!/^j[a-z0-9]{4,30}$/.test(jobId) || !isId(b?.applicant_discord_id)) return fail(400, 'Missing the position or applicant.');
    const job = await s.get(`jobs/${jobId}`, { type: 'json' });
    if (!job) return fail(404, 'Position not found.');
    if (job.status !== 'open') return fail(409, 'This position is closed.');
    const applicant = String(b.applicant_discord_id);
    if (applicant === job.ownerId) return fail(403, "You can't apply to your own position.");
    const acc = await loadAccount(applicant);
    if (!acc || acc.user.status !== 'published') return json({ ok: false, needsCard: true }, 200);
    const res = await s.setJSON(`applications/${jobId}:${applicant}`, { at: new Date().toISOString() }, { onlyIfNew: true });
    if (!res?.modified) return fail(409, "You've already applied to this position.");
    job.applicants = (job.applicants || 0) + 1;
    await s.setJSON(`jobs/${jobId}`, job);
    return json({ ok: true, job, card: cardSummary(acc, req) });
  }
  if (action === 'close-job' && method === 'POST') {
    const b = await readJson(req);
    const job = /^j[a-z0-9]{4,30}$/.test(String(b?.job_id || '')) ? await s.get(`jobs/${b.job_id}`, { type: 'json' }) : null;
    if (!job) return fail(404, 'Position not found.');
    if (String(b.by_discord_id) !== job.ownerId && !isStaff(String(b.by_discord_id))) return fail(403, 'Only the person who posted it can close it.');
    job.status = 'closed';
    await s.setJSON(`jobs/${job.id}`, job);
    return json({ ok: true, job });
  }

  return new Response(JSON.stringify({ error: 'Not found.' }), { status: 404, headers: { 'content-type': 'application/json', ...SECURITY_HEADERS } });
};
