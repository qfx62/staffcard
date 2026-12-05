// Explore: servers looking for staff, and staff cards. /api/explore/<action>
//   GET  staff                     published cards (featured first)
//   GET  servers                   live server listings (featured first)
//   GET  mine                      the signed-in member's listings and feature requests
//   POST listing {invite, roles, title, description, requirements, language}   new listing or edit (goes to review)
//   POST listing-action {guildId, action: renew|remove}
//   POST feature-request {kind: server|staff, guildId?, months, note}
//
// Storage:
//   listings/{guildId}      one listing per Discord server (status pending | live | rejected)
//   featured/staff/{id}     { until } a featured staff card
//   featurereq/{id}         a request to be featured; an admin turns it on after payment
//   listrate/{id}           daily limit for new listings
import { AVAILABILITY, cardColors } from '../public/js/shared.mjs';
import { emit } from './events.mjs';
import { avatarUrl, env, fail, json, loadAccount, randomToken, sameOrigin, sessionUser, siteConfig, store } from './server.mjs';

export const LISTING_ROLES = ['Moderator', 'Admin', 'Helper', 'Support', 'Developer', 'Bot developer', 'Event manager',
  'Community manager', 'Partner manager', 'Designer', 'Content creator', 'Other'];
export const LANGUAGES = ['English', 'German', 'Spanish', 'French', 'Portuguese', 'Turkish', 'Arabic', 'Hindi', 'Russian', 'Other'];
// Shown on the Explore page. Change the prices here.
export const FEATURE_PLANS = {
  server: { price: '€4.99', period: 'month', perks: ['Top of Explore, above every other server', 'Highlighted with a gold frame', 'A "Spotlight" badge on your listing'] },
  staff: { price: '€2.99', period: 'month', perks: ['Top of the staff list on Explore', 'Highlighted with a gold frame', 'More servers see your card first'] },
};
const LISTING_DAYS = 30;
const DAY = 864e5;

const line = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const text = (v, n) => String(v ?? '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const now = () => new Date().toISOString();
const future = (iso) => !!iso && Date.parse(iso) > Date.now();

async function readJson(req) {
  if (+(req.headers.get('content-length') || 0) > 8_000) return null;
  try { return await req.json(); } catch { return null; }
}

/** discord.gg/abc, discord.com/invite/abc or just abc → "abc" (or null). */
export function inviteCode(raw) {
  const m = String(raw || '').trim().match(/^(?:https?:\/\/)?(?:www\.)?(?:discord(?:app)?\.(?:gg|com\/invite)\/)?([a-zA-Z0-9-]{2,40})\/?$/);
  return m ? m[1] : null;
}

/**
 * Asks Discord about an invite: { status: 'ok', data } | { status: 'unknown' } (no such invite) | { status: 'error' }
 * (Discord didn't answer, e.g. rate limits on shared hosting addresses). Sent with the bot's token when there is one,
 * because Discord limits anonymous requests from cloud servers much harder.
 */
export async function fetchInvite(code) {
  if (typeof globalThis.__staffcardInvite === 'function') { // tests
    const d = await globalThis.__staffcardInvite(code);
    return d ? { status: 'ok', data: d } : { status: 'unknown' };
  }
  const headers = { 'user-agent': 'DiscordBot (https://staffcard.me, 1.0)' };
  const token = env('DISCORD_BOT_TOKEN');
  if (token) headers.authorization = `Bot ${token}`;
  try {
    const r = await fetch(`https://discord.com/api/v10/invites/${encodeURIComponent(code)}?with_counts=true&with_expiration=true`, { headers });
    if (r.ok) return { status: 'ok', data: await r.json() };
    if (r.status === 404) return { status: 'unknown' };
    console.warn(`discord invite lookup ${code}: HTTP ${r.status}`);
    return { status: 'error' };
  } catch (e) { console.warn(`discord invite lookup ${code}: ${e.message}`); return { status: 'error' }; }
}

/** The invite's details, or null when it doesn't exist or Discord didn't answer. */
export async function lookupInvite(code) {
  const r = await fetchInvite(code);
  return r.status === 'ok' ? r.data : null;
}

/** What the public sees of a listing. */
export const listingOut = (l) => ({
  id: l.id, guildName: l.guildName, icon: l.icon, invite: `https://discord.gg/${l.invite}`, members: l.members || null, online: l.online || null,
  title: l.title, description: l.description, requirements: l.requirements, roles: l.roles, language: l.language,
  featured: future(l.featuredUntil), approvedAt: l.approvedAt || null, updatedAt: l.updatedAt,
});

export async function liveListings() {
  const rows = await store().list('listings/', { limit: 5000 });
  return rows.map((r) => r.value).filter((l) => l?.status === 'live' && future(l.expiresAt));
}

/** Published cards for Explore, with the numbers people sort by. */
export async function staffDirectory(req) {
  const s = store(), { origin } = siteConfig(req);
  const [users, contents, verifs, vouchRecs, likes, featured, looks] = await Promise.all([
    s.list('users/', { limit: 20000 }), s.list('content/', { limit: 20000 }), s.list('verification/', { limit: 20000 }),
    s.list('vouches/', { limit: 20000 }), s.list('likes/', { limit: 200000 }), s.list('featured/staff/', { limit: 1000 }),
    s.list('appearance/', { limit: 20000 }),
  ]);
  const by = (rows, prefix) => new Map(rows.map((r) => [r.key.slice(prefix.length), r.value]));
  const content = by(contents, 'content/'), verification = by(verifs, 'verification/'), vouches = by(vouchRecs, 'vouches/'), feat = by(featured, 'featured/staff/'), appearance = by(looks, 'appearance/');
  const likeCount = new Map();
  for (const r of likes) { const id = r.key.slice(6, r.key.indexOf(':')); likeCount.set(id, (likeCount.get(id) || 0) + 1); }

  return users.map((u) => u.value).filter((u) => u?.status === 'published' && u.handle && !u.suspended).map((u) => {
    const c = content.get(u.discordId) || {}, st = verification.get(u.discordId)?.roles || {};
    const approved = (vouches.get(u.discordId)?.approved || []).filter((v) => !v.imported);
    const rating = approved.length ? Math.round((approved.reduce((n, v) => n + (+v.rating || 0), 0) / approved.length) * 10) / 10 : null;
    const theme = cardColors(appearance.get(u.discordId) || {});
    return {
      handle: u.handle, name: c.displayName || u.globalName || u.handle, headline: c.headline || '',
      avatar: avatarUrl(u, c, origin), specialties: (c.specialties || []).slice(0, 6),
      verified: (c.roles || []).filter((r) => st[r.id] === 'verified').length, roles: (c.roles || []).length,
      vouches: approved.length, rating, likes: likeCount.get(u.discordId) || 0,
      availability: (AVAILABILITY[c.availability] || AVAILABILITY.open).label, open: (c.availability || 'open') === 'open',
      featured: future(feat.get(u.discordId)?.until), publishedAt: u.publishedAt || null, accent: theme.via,
    };
  });
}

export default async (req, context) => {
  const action = context.params.action;
  const me = sessionUser(req);
  const s = store();

  if (req.method === 'GET' && action === 'staff') {
    const list = await staffDirectory(req);
    return json({ staff: list, plans: FEATURE_PLANS }, 200, { 'cache-control': 'public, max-age=60' });
  }
  if (req.method === 'GET' && action === 'servers') {
    const list = (await liveListings()).map(listingOut);
    return json({ servers: list, roles: LISTING_ROLES, languages: LANGUAGES, plans: FEATURE_PLANS }, 200, { 'cache-control': 'public, max-age=60' });
  }
  if (req.method === 'GET' && action === 'mine') {
    if (!me) return json({ signedIn: false, roles: LISTING_ROLES, languages: LANGUAGES, plans: FEATURE_PLANS });
    const acc = await loadAccount(me);
    const [listings, reqs, feat] = await Promise.all([s.list('listings/', { limit: 5000 }), s.list('featurereq/', { limit: 5000 }), s.get(`featured/staff/${me}`, { type: 'json' })]);
    return json({
      signedIn: true, roles: LISTING_ROLES, languages: LANGUAGES, plans: FEATURE_PLANS,
      card: acc ? { handle: acc.user.handle, published: acc.user.status === 'published', featuredUntil: future(feat?.until) ? feat.until : null } : null,
      listings: listings.map((r) => r.value).filter((l) => l.ownerId === me).map((l) => ({ ...listingOut(l), status: l.status, note: l.note || null,
        expiresAt: l.expiresAt || null, featuredUntil: future(l.featuredUntil) ? l.featuredUntil : null, inviteCode: l.invite })),
      requests: reqs.map((r) => r.value).filter((r) => r.userId === me).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 10),
    });
  }

  if (req.method !== 'POST') return fail(405, 'Method not allowed.');
  if (!sameOrigin(req)) return fail(403, 'Cross-site request blocked.');
  if (!me) return fail(401, 'Sign in with Discord first.');
  const acc = await loadAccount(me);
  if (!acc) return fail(401, 'Sign in with Discord first.');
  const body = await readJson(req);
  if (!body) return fail(400, 'Nothing to send.');

  /* ---- new listing, or edit your own ---- */
  if (action === 'listing') {
    const code = inviteCode(body.invite);
    if (!code) return fail(422, 'Paste a Discord invite link, like discord.gg/yourserver.', { field: 'invite' });
    const title = line(body.title, 80), description = text(body.description, 1200), requirements = text(body.requirements, 600);
    const roles = [...new Set((Array.isArray(body.roles) ? body.roles : []).filter((r) => LISTING_ROLES.includes(r)))].slice(0, 6);
    const language = LANGUAGES.includes(body.language) ? body.language : 'English';
    if (title.length < 5) return fail(422, 'Give your post a title (at least 5 characters).', { field: 'title' });
    if (!roles.length) return fail(422, 'Pick at least one position you are looking for.', { field: 'roles' });
    if (description.length < 40) return fail(422, 'Describe your server and the job in at least 40 characters.', { field: 'description' });

    const inv = await lookupInvite(code);
    if (!inv?.guild?.id) return fail(422, "That invite doesn't work. Check that it's valid and hasn't expired.", { field: 'invite' });
    if (inv.expires_at) return fail(422, 'That invite expires. Create one that never expires (Invite people → Edit invite link → Expire after: Never).', { field: 'invite' });

    const guildId = String(inv.guild.id), key = `listings/${guildId}`;
    const prev = await s.get(key, { type: 'json' });
    if (prev && prev.ownerId !== me) return fail(409, 'This server is already listed by someone else. Ask them, or open a ticket if that is wrong.', { field: 'invite' });
    if (!prev) {
      const day = now().slice(0, 10), rate = (await s.get(`listrate/${me}`, { type: 'json' })) || {};
      const used = rate.day === day ? rate.count : 0;
      if (used >= 3) return fail(429, 'You can list up to 3 servers a day.');
      await s.setJSON(`listrate/${me}`, { day, count: used + 1 });
    }
    const icon = inv.guild.icon ? `https://cdn.discordapp.com/icons/${guildId}/${inv.guild.icon}.${inv.guild.icon.startsWith('a_') ? 'gif' : 'png'}?size=128` : null;
    const listing = {
      ...(prev || {}), id: guildId, ownerId: me, invite: code, guildName: line(inv.guild.name, 100), icon,
      members: inv.approximate_member_count || null, online: inv.approximate_presence_count || null,
      title, description, requirements, roles, language, status: 'pending', note: null,
      createdAt: prev?.createdAt || now(), updatedAt: now(),
    };
    await s.setJSON(key, listing);
    await emit('listing_submitted', { guildId, ownerId: me, guildName: listing.guildName, edit: !!prev });
    return json({ ok: true, listing: { ...listingOut(listing), status: 'pending' },
      message: prev ? 'Saved. Our team checks the changes before it goes live again.' : 'Sent! Our team checks it and it goes live on Explore once approved.' });
  }

  /* ---- renew (keep it on Explore another 30 days) or remove ---- */
  if (action === 'listing-action') {
    const key = `listings/${String(body.guildId || '').replace(/\D/g, '')}`;
    const l = await s.get(key, { type: 'json' });
    if (!l || l.ownerId !== me) return fail(404, 'Listing not found.');
    if (body.action === 'remove') { await s.delete(key); return json({ ok: true }); }
    if (body.action === 'renew') {
      if (l.status !== 'live') return fail(409, 'Only live listings can be renewed.');
      if (Date.parse(l.expiresAt) - Date.now() > 7 * DAY) return fail(409, 'You can renew in the last 7 days before it ends.');
      l.expiresAt = new Date(Math.max(Date.now(), Date.parse(l.expiresAt) || 0) + LISTING_DAYS * DAY).toISOString();
      await s.setJSON(key, l);
      return json({ ok: true, expiresAt: l.expiresAt });
    }
    return fail(400, 'Unknown action.');
  }

  /* ---- ask to be featured (an admin turns it on once it's paid) ---- */
  if (action === 'feature-request') {
    const kind = body.kind === 'server' ? 'server' : body.kind === 'staff' ? 'staff' : null;
    if (!kind) return fail(400, 'Choose what to feature.');
    const months = Math.min(12, Math.max(1, Math.round(+body.months || 1)));
    let guildId = null, guildName = null;
    if (kind === 'server') {
      const l = await s.get(`listings/${String(body.guildId || '').replace(/\D/g, '')}`, { type: 'json' });
      if (!l || l.ownerId !== me) return fail(404, 'Pick one of your listed servers.');
      if (l.status !== 'live') return fail(409, 'Your listing has to be approved before it can be featured.');
      guildId = l.id; guildName = l.guildName;
    } else if (acc.user.status !== 'published') return fail(409, 'Publish your card first.');
    const open = (await s.list('featurereq/', { limit: 5000 })).some((r) => r.value.userId === me && r.value.status === 'open' && r.value.kind === kind && r.value.guildId === guildId);
    if (open) return fail(409, 'You already have a request open. Our team will contact you.');
    const id = `f${Date.now().toString(36)}${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
    await s.setJSON(`featurereq/${id}`, { id, kind, userId: me, username: acc.user.discordUsername, handle: acc.user.handle, guildId, guildName, months,
      note: text(body.note, 400), status: 'open', createdAt: now() });
    await emit('feature_requested', { id, kind, userId: me, guildId, months });
    return json({ ok: true, message: "Request sent. Our team will message you on Discord about payment, then switch it on." });
  }

  return fail(404, 'Not found.');
};
