// StaffCard team dashboard API: /api/admin/<action>. Access comes from Discord roles (see perms.mjs).
//
//   GET  me                                         what this person may do
//   GET  queue                                      roles (verify) and vouches (staff) waiting, with context on each vouch
//   POST review {key, decision, note}               approve | reject one item
//   POST review-bulk {keys, decision, note}         the same for many items
//   GET  vouches?handle=                            a card's approved vouches (admin)
//   POST remove-vouch {handle, vouchId, note}       take an approved vouch off a card (admin)
//   GET  listings                                   server listings by status (staff)
//   POST listing {id, action, note, days}           approve | reject | remove | feature | unfeature (feature: admin)
//   GET  reports                                    open and recent reports (admin)
//   POST report {id, action, note}                  dismiss | resolve | suspend (admin)
//   GET  featured                                   featured cards, servers and open requests (admin)
//   POST feature-staff {handle, days | remove}      (admin)
//   POST feature-request {id, action}               activate | decline a request (admin)
//   POST suspend {handle, on, reason}               hide a card / show it again (admin)
//   GET  history                                    the latest decisions (admin)
import { handleKey } from '../public/js/shared.mjs';
import { emit } from './events.mjs';
import { listingOut } from './explore.mjs';
import { notify } from './notify.mjs';
import { needFor, perms } from './perms.mjs';
import { REPORT_REASONS } from './report.mjs';
import { decide } from './review.mjs';
import { avatarUrl, fail, json, loadAccount, ownerOfHandle, randomToken, sameOrigin, sessionUser, siteConfig, store, urlFor } from './server.mjs';

const DAY = 864e5;
const now = () => new Date().toISOString();
const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const future = (iso) => !!iso && Date.parse(iso) > Date.now();

async function readJson(req) {
  if (+(req.headers.get('content-length') || 0) > 32_000) return null;
  try { return await req.json(); } catch { return null; }
}

async function log(staffId, action, details) {
  await store().setJSON(`adminlog/${String(Date.now()).padStart(13, '0')}-${randomToken(3).replace(/[^a-zA-Z0-9]/g, '')}`, { staffId, action, ...details, at: now() });
}

async function accountByHandle(handle) {
  const id = await ownerOfHandle(handleKey(handle));
  return id ? loadAccount(id) : null;
}

/** Context for a vouch so reviewers can spot fakes: account age, other pending vouches by the same person, earlier rejections. */
async function vouchContext(items, s) {
  const pendingBy = new Map();
  for (const v of items) pendingBy.set(v.authorId, (pendingBy.get(v.authorId) || 0) + 1);
  const log = await s.list('reviewlog/', { limit: 5000 });
  const rejectedBy = new Map();
  for (const { value: e } of log) if (e.kind === 'vouch' && e.decision === 'reject' && e.authorId) rejectedBy.set(e.authorId, (rejectedBy.get(e.authorId) || 0) + 1);
  const cache = new Map();
  const user = async (id) => { if (!cache.has(id)) cache.set(id, id ? await s.get(`users/${id}`, { type: 'json' }) : null); return cache.get(id); };
  return Promise.all(items.map(async (v) => {
    const author = await user(v.authorId);
    const ageDays = author?.createdAt ? Math.floor((Date.now() - Date.parse(author.createdAt)) / DAY) : null;
    // Discord IDs contain the account's creation time (ms since 2015).
    const discordAgeDays = /^\d{15,25}$/.test(v.authorId || '') ? Math.floor((Date.now() - (Number(BigInt(v.authorId) >> 22n) + 1420070400000)) / DAY) : null;
    const flags = [];
    if (discordAgeDays != null && discordAgeDays < 30) flags.push(`Discord account is ${discordAgeDays} days old`);
    if ((pendingBy.get(v.authorId) || 0) >= 3) flags.push(`${pendingBy.get(v.authorId)} vouches waiting from this person`);
    if (rejectedBy.get(v.authorId)) flags.push(`${rejectedBy.get(v.authorId)} earlier vouch${rejectedBy.get(v.authorId) > 1 ? 'es' : ''} rejected`);
    if ((v.text || '').length < 40) flags.push('Very short');
    if (!author) flags.push('Never signed in to StaffCard');
    return { ...v, context: { staffcardAgeDays: ageDays, discordAgeDays, pendingFromAuthor: pendingBy.get(v.authorId) || 0, rejectedBefore: rejectedBy.get(v.authorId) || 0, flags } };
  }));
}

export default async (req, context) => {
  const me = sessionUser(req);
  if (!me) return fail(401, 'Sign in first.');
  const p = await perms(me);
  if (!p.any) return fail(403, 'This page is only for the StaffCard team.');
  const { pathname, searchParams } = new URL(req.url);
  const action = context?.params?.action || pathname.split('/').pop();
  const s = store();
  const need = (k) => (p[k] ? null : fail(403, k === 'admin' ? 'Only admins can do that.' : "Your role can't do that."));
  if (req.method !== 'GET' && !sameOrigin(req)) return fail(403, 'Cross-site request blocked.');
  const body = req.method === 'POST' ? await readJson(req) : null;
  if (req.method === 'POST' && !body) return fail(400, 'Nothing to send.');

  if (action === 'me' && req.method === 'GET') {
    const acc = await loadAccount(me);
    return json({ perms: p, user: { id: me, name: acc?.content.displayName || acc?.user.discordUsername || 'Team member', avatar: acc ? avatarUrl(acc.user, acc.content, siteConfig(req).origin) : null } });
  }

  /* ---------------- review queue ---------------- */
  if (action === 'queue' && req.method === 'GET') {
    const items = await s.list('queue/', { limit: 5000 });
    const withLink = (v) => ({ ...v, url: v.handle || v.targetHandle ? urlFor(v.handle || v.targetHandle, req) : null });
    const roles = p.verify ? items.filter((i) => i.value.kind === 'role').map((i) => ({ key: i.key, ...withLink(i.value) })) : [];
    const vouches = p.staff ? await vouchContext(items.filter((i) => i.value.kind === 'vouch').map((i) => ({ key: i.key, ...withLink(i.value) })), s) : [];
    return json({ roles, vouches, origin: siteConfig(req).origin });
  }

  if ((action === 'review' || action === 'review-bulk') && req.method === 'POST') {
    if (!['approve', 'reject'].includes(body.decision)) return fail(400, 'Choose approve or reject.');
    const keys = action === 'review' ? [String(body.key || '')] : (Array.isArray(body.keys) ? body.keys.map(String).slice(0, 100) : []);
    if (!keys.length) return fail(400, 'Nothing selected.');
    const results = [];
    for (const key of keys) {
      const item = await s.get(key, { type: 'json' });
      if (item && !p[needFor(item.kind)]) { results.push({ key, ok: false, error: "Your role can't review that." }); continue; }
      const r = await decide(key, body.decision, body.note, me);
      results.push({ key, ...r });
    }
    if (action === 'review') return results[0].ok ? json({ ok: true }) : fail(409, results[0].error);
    return json({ ok: true, done: results.filter((r) => r.ok).length, results });
  }

  /* ---------------- approved vouches (admin) ---------------- */
  if (action === 'vouches' && req.method === 'GET') {
    const denied = need('admin'); if (denied) return denied;
    const acc = await accountByHandle(searchParams.get('handle'));
    if (!acc) return fail(404, 'No card with that handle.');
    return json({ handle: acc.user.handle, name: acc.content.displayName, id: acc.user.discordId, suspended: !!acc.user.suspended,
      published: acc.user.status === 'published', vouches: acc.vouches.approved || [] });
  }
  if (action === 'remove-vouch' && req.method === 'POST') {
    const denied = need('admin'); if (denied) return denied;
    const acc = await accountByHandle(body.handle);
    if (!acc) return fail(404, 'No card with that handle.');
    const id = acc.user.discordId, rec = acc.vouches;
    const v = (rec.approved || []).find((x) => x.id === body.vouchId);
    if (!v) return fail(404, 'That vouch is already gone.');
    rec.approved = rec.approved.filter((x) => x.id !== body.vouchId);
    await s.setJSON(`vouches/${id}`, rec);
    if (v.authorId) await s.delete(`vouchedby/${id}:${v.authorId}`);
    const note = clip(body.note, 300);
    await notify(id, { kind: 'vouch_removed', title: `A vouch from ${v.author || 'someone'} was removed from your card`, text: note || 'It broke our vouch rules.', link: '/edit/#vouches' });
    if (v.authorId) await notify(v.authorId, { kind: 'vouch_removed', title: `Your vouch for @${acc.user.handle} was removed`, text: note || 'It broke our vouch rules.' });
    await emit('vouch_removed', { targetId: id, targetHandle: acc.user.handle, authorId: v.authorId || null, staffId: me, note: note || null });
    await log(me, 'remove-vouch', { targetHandle: acc.user.handle, author: v.author, note });
    return json({ ok: true });
  }

  /* ---------------- server listings ---------------- */
  if (action === 'listings' && req.method === 'GET') {
    const denied = need('staff'); if (denied) return denied;
    const rows = (await s.list('listings/', { limit: 5000 })).map((r) => r.value);
    const owners = new Map();
    for (const l of rows) if (!owners.has(l.ownerId)) { const u = await s.get(`users/${l.ownerId}`, { type: 'json' }); owners.set(l.ownerId, u ? { username: u.discordUsername, handle: u.status === 'published' ? u.handle : null } : null); }
    const out = (l) => ({ ...listingOut(l), status: l.status, note: l.note || null, expiresAt: l.expiresAt || null, featuredUntil: future(l.featuredUntil) ? l.featuredUntil : null,
      ownerId: l.ownerId, owner: owners.get(l.ownerId), createdAt: l.createdAt, expired: l.status === 'live' && !future(l.expiresAt) });
    return json({ listings: rows.map(out).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)) });
  }
  if (action === 'listing' && req.method === 'POST') {
    const denied = need('staff'); if (denied) return denied;
    const key = `listings/${String(body.id || '').replace(/\D/g, '')}`;
    const l = await s.get(key, { type: 'json' });
    if (!l) return fail(404, 'That listing is gone.');
    const note = clip(body.note, 300);
    if (body.action === 'approve') {
      Object.assign(l, { status: 'live', note: null, approvedAt: now(), expiresAt: new Date(Date.now() + 30 * DAY).toISOString(), reviewedBy: me });
      await notify(l.ownerId, { kind: 'listing_approved', title: `${l.guildName} is live on Explore`, text: 'It stays up for 30 days. You can renew it from Explore.', link: '/explore/?tab=servers' });
    } else if (body.action === 'reject') {
      Object.assign(l, { status: 'rejected', note: note || 'It does not meet our listing rules.', reviewedBy: me });
      await notify(l.ownerId, { kind: 'listing_rejected', title: `${l.guildName} wasn't approved for Explore`, text: l.note, link: '/explore/apply/' });
    } else if (body.action === 'remove') {
      await s.delete(key);
      await notify(l.ownerId, { kind: 'listing_removed', title: `${l.guildName} was removed from Explore`, text: note || 'It broke our listing rules.' });
      await log(me, 'listing-remove', { guildName: l.guildName, note });
      return json({ ok: true });
    } else if (body.action === 'feature' || body.action === 'unfeature') {
      const denied2 = need('admin'); if (denied2) return denied2;
      if (body.action === 'feature') {
        const days = Math.min(400, Math.max(1, Math.round(+body.days || 30)));
        l.featuredUntil = new Date(Math.max(Date.now(), Date.parse(l.featuredUntil) || 0) + days * DAY).toISOString();
        await notify(l.ownerId, { kind: 'featured', title: `${l.guildName} is featured on Explore`, text: `Until ${l.featuredUntil.slice(0, 10)}.`, link: '/explore/?tab=servers' });
      } else l.featuredUntil = null;
    } else return fail(400, 'Unknown action.');
    await s.setJSON(key, l);
    await log(me, `listing-${body.action}`, { guildName: l.guildName, note });
    return json({ ok: true });
  }

  /* ---------------- reports (admin) ---------------- */
  if (action === 'reports' && req.method === 'GET') {
    const denied = need('admin'); if (denied) return denied;
    const rows = (await s.list('reports/', { limit: 5000 })).map((r) => r.value).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const counts = new Map();
    for (const r of rows) counts.set(r.targetId, (counts.get(r.targetId) || 0) + 1);
    const susp = new Map();
    for (const r of rows) if (!susp.has(r.targetId)) susp.set(r.targetId, !!(await s.get(`users/${r.targetId}`, { type: 'json' }))?.suspended);
    return json({ reasons: REPORT_REASONS, reports: rows.slice(0, 300).map((r) => ({ ...r, reportsOnCard: counts.get(r.targetId), targetSuspended: susp.get(r.targetId),
      targetUrl: r.targetHandle ? urlFor(r.targetHandle, req) : null })) });
  }
  if (action === 'report' && req.method === 'POST') {
    const denied = need('admin'); if (denied) return denied;
    const key = `reports/${String(body.id || '').replace(/[^a-z0-9]/g, '')}`;
    const r = await s.get(key, { type: 'json' });
    if (!r) return fail(404, 'That report is gone.');
    if (!['dismiss', 'resolve', 'suspend'].includes(body.action)) return fail(400, 'Unknown action.');
    const note = clip(body.note, 300);
    if (body.action === 'suspend') {
      const user = await s.get(`users/${r.targetId}`, { type: 'json' });
      if (user) {
        await s.setJSON(`users/${r.targetId}`, { ...user, suspended: { at: now(), by: me, reason: note || REPORT_REASONS[r.reason] } });
        await notify(r.targetId, { kind: 'suspended', title: 'Your card was hidden by the StaffCard team', text: note || 'It broke our rules. Open a ticket in our Discord to appeal.' });
      }
    }
    Object.assign(r, { status: body.action === 'dismiss' ? 'dismissed' : 'resolved', action: body.action, note, handledBy: me, handledAt: now() });
    await s.setJSON(key, r);
    await s.delete(`reportedby/${r.targetId}:${r.reporterId}`);
    await notify(r.reporterId, body.action === 'dismiss'
      ? { kind: 'report_closed', title: `Your report about @${r.targetHandle} was reviewed`, text: note || "We looked into it and didn't find a rule break. Thanks for reporting." }
      : { kind: 'report_closed', title: `We took action on your report about @${r.targetHandle}`, text: 'Thanks for helping keep StaffCard honest.' });
    await emit('report_handled', { reportId: r.id, targetId: r.targetId, targetHandle: r.targetHandle, action: body.action, staffId: me });
    await log(me, `report-${body.action}`, { targetHandle: r.targetHandle, reason: r.reason, note });
    return json({ ok: true });
  }
  if (action === 'suspend' && req.method === 'POST') {
    const denied = need('admin'); if (denied) return denied;
    const acc = await accountByHandle(body.handle);
    if (!acc) return fail(404, 'No card with that handle.');
    const user = { ...acc.user };
    if (body.on) user.suspended = { at: now(), by: me, reason: clip(body.reason, 300) || null };
    else delete user.suspended;
    await s.setJSON(`users/${user.discordId}`, user);
    await notify(user.discordId, body.on
      ? { kind: 'suspended', title: 'Your card was hidden by the StaffCard team', text: clip(body.reason, 300) || 'It broke our rules. Open a ticket in our Discord to appeal.' }
      : { kind: 'unsuspended', title: 'Your card is visible again', text: 'The StaffCard team restored it.', link: user.handle ? `/u/${user.handle}` : null });
    await log(me, body.on ? 'suspend' : 'unsuspend', { targetHandle: user.handle, reason: clip(body.reason, 300) });
    return json({ ok: true, suspended: !!body.on });
  }

  /* ---------------- featured (admin) ---------------- */
  if (action === 'featured' && req.method === 'GET') {
    const denied = need('admin'); if (denied) return denied;
    const [staffRows, listingRows, reqRows] = await Promise.all([s.list('featured/staff/', { limit: 1000 }), s.list('listings/', { limit: 5000 }), s.list('featurereq/', { limit: 5000 })]);
    const staff = [];
    for (const r of staffRows) {
      if (!future(r.value.until)) continue;
      const acc = await loadAccount(r.key.slice('featured/staff/'.length));
      if (acc) staff.push({ handle: acc.user.handle, name: acc.content.displayName, until: r.value.until });
    }
    return json({
      staff,
      servers: listingRows.map((r) => r.value).filter((l) => future(l.featuredUntil)).map((l) => ({ id: l.id, guildName: l.guildName, until: l.featuredUntil })),
      requests: reqRows.map((r) => r.value).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 100),
    });
  }
  if (action === 'feature-staff' && req.method === 'POST') {
    const denied = need('admin'); if (denied) return denied;
    const acc = await accountByHandle(body.handle);
    if (!acc) return fail(404, 'No card with that handle.');
    const id = acc.user.discordId, key = `featured/staff/${id}`;
    if (body.remove) { await s.delete(key); await log(me, 'unfeature-staff', { targetHandle: acc.user.handle }); return json({ ok: true }); }
    if (acc.user.status !== 'published') return fail(409, 'That card is not published.');
    const prev = await s.get(key, { type: 'json' });
    const days = Math.min(400, Math.max(1, Math.round(+body.days || 30)));
    const until = new Date(Math.max(Date.now(), Date.parse(prev?.until) || 0) + days * DAY).toISOString();
    await s.setJSON(key, { until, by: me, at: now() });
    await notify(id, { kind: 'featured', title: 'Your card is featured on Explore', text: `Until ${until.slice(0, 10)}.`, link: '/explore/' });
    await log(me, 'feature-staff', { targetHandle: acc.user.handle, days });
    return json({ ok: true, until });
  }
  if (action === 'feature-request' && req.method === 'POST') {
    const denied = need('admin'); if (denied) return denied;
    const key = `featurereq/${String(body.id || '').replace(/[^a-z0-9]/g, '')}`;
    const r = await s.get(key, { type: 'json' });
    if (!r) return fail(404, 'That request is gone.');
    if (body.action === 'activate') {
      const days = r.months * 30;
      if (r.kind === 'staff') {
        const fk = `featured/staff/${r.userId}`, prev = await s.get(fk, { type: 'json' });
        await s.setJSON(fk, { until: new Date(Math.max(Date.now(), Date.parse(prev?.until) || 0) + days * DAY).toISOString(), by: me, at: now() });
      } else {
        const lk = `listings/${r.guildId}`, l = await s.get(lk, { type: 'json' });
        if (!l) return fail(404, 'That server is no longer listed.');
        l.featuredUntil = new Date(Math.max(Date.now(), Date.parse(l.featuredUntil) || 0) + days * DAY).toISOString();
        await s.setJSON(lk, l);
      }
      await notify(r.userId, { kind: 'featured', title: r.kind === 'staff' ? 'Your card is now featured on Explore' : `${r.guildName} is now featured on Explore`, text: `For ${r.months} month${r.months > 1 ? 's' : ''}. Thank you!`, link: '/explore/' });
    } else if (body.action === 'decline') {
      await notify(r.userId, { kind: 'feature_declined', title: 'Your feature request was closed', text: clip(body.note, 300) || 'Open a ticket in our Discord if you have questions.' });
    } else return fail(400, 'Unknown action.');
    Object.assign(r, { status: body.action === 'activate' ? 'active' : 'declined', handledBy: me, handledAt: now() });
    await s.setJSON(key, r);
    await log(me, `feature-request-${body.action}`, { kind: r.kind, user: r.username, guildName: r.guildName, months: r.months });
    return json({ ok: true });
  }

  /* ---------------- history (admin) ---------------- */
  if (action === 'history' && req.method === 'GET') {
    const denied = need('admin'); if (denied) return denied;
    const [reviews, admin] = await Promise.all([s.list('reviewlog/', { limit: 5000 }), s.list('adminlog/', { limit: 5000 })]);
    const rows = [...reviews.map((r) => ({ ...r.value, at: r.value.at, type: 'review' })), ...admin.map((r) => ({ ...r.value, type: 'admin' }))]
      .sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 150);
    const names = new Map();
    for (const r of rows) if (r.staffId && !names.has(r.staffId)) { const u = await s.get(`users/${r.staffId}`, { type: 'json' }); names.set(r.staffId, u?.globalName || u?.discordUsername || r.staffId); }
    return json({ history: rows.map((r) => ({ ...r, staffName: names.get(r.staffId) || 'Unknown' })) });
  }

  return fail(404, 'Not found.');
};
