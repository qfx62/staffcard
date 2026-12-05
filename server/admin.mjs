// StaffCard team dashboard API: /api/admin/<action>. Access comes from Discord roles (see perms.mjs).
//
//   GET  me                                         what this person may do
//   GET  queue                                      roles and vouches waiting (Verification Team), with context on each vouch
//   POST review {key, decision, note}               approve | reject one item
//   POST review-bulk {keys, decision, note}         the same for many items
//   GET  vouches?handle=                            a card's approved vouches (admin)
//   POST remove-vouch {handle, vouchId, note}       take an approved vouch off a card (admin)
//   GET  listings                                   server listings by status (admin)
//   POST listing {id, action, note, days}           approve | reject | remove | feature | unfeature (admin)
//   GET  reports                                    open and recent reports (admin)
//   POST report {id, action, note}                  dismiss | resolve | suspend (admin)
//   GET  featured                                   featured cards, servers and open requests (admin)
//   POST feature-staff {handle, days | remove}      (admin)
//   POST feature-request {id, action}               activate | decline a request (admin)
//   POST suspend {handle, on, reason}               hide a card / show it again (admin)
//   GET  history                                    the latest decisions (admin)
//   GET  all-vouches                                every approved and rejected/removed vouch (admin)
//   POST vouch-action {targetId, vouchId, action, note}   remove (approved) | restore | delete (rejected) (admin)
//   GET  accounts                                   every account with a short summary (admin)
//   GET  account?id=                                one account in full (admin)
//   POST account-action {id, action, ...}           suspend | unsuspend | unpublish | release-handle | role | feature | unfeature | delete (admin)
import { handleKey } from '../public/js/shared.mjs';
import { emit } from './events.mjs';
import { listingOut } from './explore.mjs';
import { notify } from './notify.mjs';
import { needFor, perms } from './perms.mjs';
import { REPORT_REASONS } from './report.mjs';
import { deleteAccount } from './delete-account.mjs';
import { withDetails } from './queue-details.mjs';
import { decide } from './review.mjs';
import { avatarUrl, fail, json, loadAccount, ownerOfHandle, randomToken, sameOrigin, sessionUser, siteConfig, store, urlFor } from './server.mjs';

const DAY = 864e5;
const now = () => new Date().toISOString();
const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const future = (iso) => !!iso && Date.parse(iso) > Date.now();
const byKey = (rows, prefix) => new Map(rows.map((r) => [r.key.slice(prefix.length), r.value]));
const newestFirst = (a, b) => (String(a.at || '') < String(b.at || '') ? 1 : -1);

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
    const roles = p.verify ? await withDetails(items.filter((i) => i.value.kind === 'role').map((i) => ({ key: i.key, ...withLink(i.value) })), req) : [];
    const vouches = p.verify ? await withDetails(await vouchContext(items.filter((i) => i.value.kind === 'vouch').map((i) => ({ key: i.key, ...withLink(i.value) })), s), req) : [];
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
    const denied = need('admin'); if (denied) return denied;
    const rows = (await s.list('listings/', { limit: 5000 })).map((r) => r.value);
    const owners = new Map();
    for (const l of rows) if (!owners.has(l.ownerId)) { const u = await s.get(`users/${l.ownerId}`, { type: 'json' }); owners.set(l.ownerId, u ? { username: u.discordUsername, handle: u.status === 'published' ? u.handle : null } : null); }
    const out = (l) => ({ ...listingOut(l), status: l.status, note: l.note || null, expiresAt: l.expiresAt || null, featuredUntil: future(l.featuredUntil) ? l.featuredUntil : null,
      ownerId: l.ownerId, owner: owners.get(l.ownerId), createdAt: l.createdAt, expired: l.status === 'live' && !future(l.expiresAt) });
    return json({ listings: rows.map(out).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)) });
  }
  if (action === 'listing' && req.method === 'POST') {
    const denied = need('admin'); if (denied) return denied;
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

  /* ---------------- all vouches (admin) ---------------- */
  if (action === 'all-vouches' && req.method === 'GET') {
    const denied = need('admin'); if (denied) return denied;
    const [recs, rejectedRows, userRows, contentRows, log] = await Promise.all([s.list('vouches/', { limit: 20000 }), s.list('vouchrejected/', { limit: 20000 }),
      s.list('users/', { limit: 20000 }), s.list('content/', { limit: 20000 }), s.list('reviewlog/', { limit: 5000 })]);
    const users = byKey(userRows, 'users/'), contents = byKey(contentRows, 'content/');
    const who = (id) => { const u = users.get(id); return u ? { handle: u.handle || null, name: contents.get(id)?.displayName || u.globalName || u.discordUsername || null } : {}; };
    const approved = [];
    for (const { key, value } of recs) {
      const targetId = key.slice('vouches/'.length), t = who(targetId);
      for (const v of value?.approved || []) approved.push({ ...v, status: 'approved', targetId, targetHandle: t.handle || null, targetName: t.name || null, at: v.date });
    }
    const rejected = rejectedRows.map(({ value: r }) => ({ ...r, targetHandle: who(r.targetId).handle || r.targetHandle, targetName: who(r.targetId).name || r.targetName }));
    // Rejections from before full records were kept: only the log line is left.
    const known = new Set(rejected.map((r) => `queue/vouch/${r.id}`));
    const legacy = log.map((r) => r.value).filter((e) => e.kind === 'vouch' && e.decision === 'reject' && !e.kept && !known.has(e.key))
      .map((e) => ({ id: String(e.key).split('/').pop(), status: 'rejected', legacy: true, title: e.title, note: e.note || null, staffId: e.staffId, at: e.at,
        targetId: e.ownerId, targetHandle: who(e.ownerId).handle || null, authorId: e.authorId }));
    return json({ approved: approved.sort(newestFirst), rejected: [...rejected, ...legacy].sort(newestFirst) });
  }
  if (action === 'vouch-action' && req.method === 'POST') {
    const denied = need('admin'); if (denied) return denied;
    const targetId = String(body.targetId || '').replace(/\D/g, ''), vouchId = String(body.vouchId || '');
    if (!/^[a-z0-9]{4,40}$/i.test(vouchId)) return fail(400, 'Unknown vouch.');
    const note = clip(body.note, 300);
    const target = targetId ? await s.get(`users/${targetId}`, { type: 'json' }) : null;
    const handle = target?.handle || null;
    if (body.action === 'remove') {
      const rec = await s.get(`vouches/${targetId}`, { type: 'json' });
      const v = (rec?.approved || []).find((x) => x.id === vouchId);
      if (!v) return fail(404, 'That vouch is already gone.');
      rec.approved = rec.approved.filter((x) => x.id !== vouchId);
      await s.setJSON(`vouches/${targetId}`, rec);
      if (v.authorId) await s.delete(`vouchedby/${targetId}:${v.authorId}`);
      await s.setJSON(`vouchrejected/${vouchId}`, { ...v, status: 'removed', targetId, targetHandle: handle, note: note || null, staffId: me, at: now() });
      await notify(targetId, { kind: 'vouch_removed', title: `A vouch from ${v.author || 'someone'} was removed from your card`, text: note || 'It broke our vouch rules.', link: '/edit/#vouches' });
      if (v.authorId) await notify(v.authorId, { kind: 'vouch_removed', title: `Your vouch for ${handle ? '@' + handle : 'a card'} was removed`, text: note || 'It broke our vouch rules.' });
      await emit('vouch_removed', { targetId, targetHandle: handle, authorId: v.authorId || null, staffId: me, note: note || null });
      await log(me, 'remove-vouch', { targetHandle: handle, author: v.author, note });
      return json({ ok: true });
    }
    const key = `vouchrejected/${vouchId}`;
    const r = await s.get(key, { type: 'json' });
    if (!r) return fail(404, 'That record is gone (older rejections only kept a log line).');
    if (body.action === 'restore') {
      const rec = (await s.get(`vouches/${r.targetId}`, { type: 'json' })) || { approved: [] };
      rec.approved = (rec.approved || []).filter((x) => x.id !== r.id);
      rec.approved.unshift({ id: r.id, author: r.author, authorId: r.authorId || null, authorHandle: r.authorHandle || null, authorUsername: r.authorUsername || null,
        authorAvatar: r.authorAvatar || null, rating: r.rating, text: r.text, date: r.date });
      await s.setJSON(`vouches/${r.targetId}`, rec);
      if (r.authorId) await s.setJSON(`vouchedby/${r.targetId}:${r.authorId}`, { at: now(), from: 'restored' });
      await s.delete(key);
      await notify(r.targetId, { kind: 'vouch_received', title: `${r.author || 'Someone'} vouched for you (${r.rating}★)`, text: r.text, link: '/edit/#vouches' });
      if (r.authorId) await notify(r.authorId, { kind: 'vouch_approved', title: `Your vouch for ${r.targetHandle ? '@' + r.targetHandle : 'a card'} was approved after all`, text: 'It now shows on their card.' });
      await log(me, 'restore-vouch', { targetHandle: r.targetHandle, author: r.author, note });
      return json({ ok: true });
    }
    if (body.action === 'delete') {
      await s.delete(key);
      if (r.authorId) await s.delete(`vouchedby/${r.targetId}:${r.authorId}`); // they may vouch for this card again
      await log(me, 'delete-vouch-record', { targetHandle: r.targetHandle, author: r.author, note });
      return json({ ok: true });
    }
    return fail(400, 'Unknown action.');
  }

  /* ---------------- accounts (admin) ---------------- */
  if (action === 'accounts' && req.method === 'GET') {
    const denied = need('admin'); if (denied) return denied;
    const [userRows, contentRows, verRows, vouchRows, reportRows, featRows] = await Promise.all(['users/', 'content/', 'verification/', 'vouches/', 'reports/', 'featured/staff/']
      .map((prefix) => s.list(prefix, { limit: 20000 })));
    const contents = byKey(contentRows, 'content/'), vers = byKey(verRows, 'verification/'), vouchRecs = byKey(vouchRows, 'vouches/'), feat = byKey(featRows, 'featured/staff/');
    const openReports = new Map();
    for (const { value: r } of reportRows) if (r?.status === 'open') openReports.set(r.targetId, (openReports.get(r.targetId) || 0) + 1);
    const origin = siteConfig(req).origin;
    const accounts = userRows.map(({ key, value: u }) => {
      const id = key.slice('users/'.length), c = contents.get(id), states = vers.get(id)?.roles || {}, roles = c?.roles || [];
      return { id, handle: u.handle || null, name: c?.displayName || u.globalName || u.discordUsername || id, username: u.discordUsername || null,
        avatar: avatarUrl(u, c, origin), status: u.status === 'published' ? 'published' : 'draft', suspended: !!u.suspended, createdAt: u.createdAt || null,
        roles: roles.length, verified: roles.filter((r) => states[r.id] === 'verified').length, inReview: roles.filter((r) => states[r.id] === 'in_review').length,
        vouches: (vouchRecs.get(id)?.approved || []).length, reports: openReports.get(id) || 0, featured: future(feat.get(id)?.until) };
    }).sort((a, b) => (String(a.createdAt || '') < String(b.createdAt || '') ? 1 : -1));
    return json({ accounts });
  }
  if (action === 'account' && req.method === 'GET') {
    const denied = need('admin'); if (denied) return denied;
    const id = String(searchParams.get('id') || '').replace(/\D/g, '');
    const acc = id ? await loadAccount(id) : null;
    if (!acc) return fail(404, 'No account with that ID.');
    const [vouchRows, reportRows, listingRows, feat, rejectedRows] = await Promise.all([s.list('vouches/', { limit: 20000 }), s.list('reports/', { limit: 20000 }),
      s.list('listings/', { limit: 5000 }), s.get(`featured/staff/${id}`, { type: 'json' }), s.list('vouchrejected/', { limit: 20000 })]);
    const written = [];
    for (const { key, value } of vouchRows) for (const v of value?.approved || []) if (v.authorId === id) written.push({ ...v, targetId: key.slice('vouches/'.length) });
    for (const w of written) w.targetHandle = (await s.get(`users/${w.targetId}`, { type: 'json' }))?.handle || null;
    const u = acc.user, c = acc.content, states = acc.verification.roles || {}, notes = acc.verification.notes || {};
    return json({ account: {
      id, handle: u.handle || null, name: c.displayName || u.globalName || u.discordUsername, username: u.discordUsername || null,
      avatar: avatarUrl(u, c, siteConfig(req).origin), status: u.status === 'published' ? 'published' : 'draft', suspended: u.suspended || null,
      createdAt: u.createdAt || null, updatedAt: u.updatedAt || null, url: u.handle && u.status === 'published' ? urlFor(u.handle, req) : null,
      headline: c.headline || '', team: (await perms(id)).any,
      roles: (c.roles || []).map((r) => ({ id: r.id, role: r.role, server: r.server, start: r.start, end: r.end, members: r.members || null, summary: r.summary || '',
        state: states[r.id] || 'none', note: notes[r.id] || null })),
      vouches: acc.vouches.approved || [],
      rejectedAbout: rejectedRows.filter((r) => r.value?.targetId === id).length,
      written,
      reports: reportRows.map((r) => r.value).filter((r) => r?.targetId === id).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, 20),
      listings: listingRows.map((r) => r.value).filter((l) => l?.ownerId === id).map((l) => ({ id: l.id, guildName: l.guildName, status: l.status })),
      featuredUntil: future(feat?.until) ? feat.until : null,
    } });
  }
  if (action === 'account-action' && req.method === 'POST') {
    const denied = need('admin'); if (denied) return denied;
    const id = String(body.id || '').replace(/\D/g, '');
    const acc = id ? await loadAccount(id) : null;
    if (!acc) return fail(404, 'No account with that ID.');
    const user = { ...acc.user }, note = clip(body.note ?? body.reason, 300), handle = user.handle || null;
    const saveUser = () => s.setJSON(`users/${id}`, user);
    switch (body.action) {
      case 'suspend':
      case 'unsuspend': {
        const on = body.action === 'suspend';
        if (on && id === me) return fail(409, "You can't suspend yourself.");
        if (on) user.suspended = { at: now(), by: me, reason: note || null }; else delete user.suspended;
        await saveUser();
        await notify(id, on
          ? { kind: 'suspended', title: 'Your card was hidden by the StaffCard team', text: note || 'It broke our rules. Open a ticket in our Discord to appeal.' }
          : { kind: 'unsuspended', title: 'Your card is visible again', text: 'The StaffCard team restored it.', link: handle ? `/u/${handle}` : null });
        await log(me, body.action, { targetHandle: handle, targetId: id, reason: note });
        return json({ ok: true });
      }
      case 'unpublish': {
        if (user.status !== 'published') return fail(409, 'That card is not published.');
        user.status = 'draft';
        await saveUser();
        await notify(id, { kind: 'unpublished', title: 'Your card was unpublished by the StaffCard team', text: note || 'Fix it in the editor and publish it again.', link: '/edit/' });
        await log(me, 'unpublish', { targetHandle: handle, targetId: id, note });
        return json({ ok: true });
      }
      case 'release-handle': {
        if (!handle) return fail(409, 'This account has no handle.');
        await s.delete(`handles/${handle}`);
        user.handle = null; user.status = 'draft';
        await saveUser();
        await notify(id, { kind: 'handle_released', title: `Your handle @${handle} was taken back by the StaffCard team`, text: note || 'Pick a new handle in the editor to publish your card again.', link: '/edit/' });
        await log(me, 'release-handle', { targetHandle: handle, targetId: id, note });
        return json({ ok: true });
      }
      case 'role': {
        const v = { roles: {}, sigs: {}, notes: {}, ...acc.verification };
        v.notes = { ...(v.notes || {}) };
        const role = (acc.content.roles || []).find((r) => r.id === body.roleId);
        if (!role || !(role.id in (v.roles || {}))) return fail(404, 'That role is gone.');
        if (!['verified', 'rejected', 'in_review'].includes(body.state)) return fail(400, 'Unknown state.');
        v.roles = { ...v.roles, [role.id]: body.state };
        if (note) v.notes[role.id] = note; else delete v.notes[role.id];
        await s.setJSON(`verification/${id}`, v);
        const qk = `queue/role/${id}:${role.id}`;
        if (body.state === 'in_review') {
          await s.setJSON(qk, { kind: 'role', ownerId: id, roleId: role.id, handle, displayName: acc.content.displayName, server: role.server, role: role.role,
            start: role.start, end: role.end, members: role.members, summary: role.summary, submittedAt: now(),
            invite: role.invite || null, guildId: role.guildId || null, guildName: role.guildName || null, guildIcon: role.guildIcon || null });
        } else {
          await s.delete(qk);
          await notify(id, body.state === 'verified'
            ? { kind: 'role_verified', title: `${role.role} at ${role.server} is verified`, text: 'It now shows a verified tick on your card.', link: '/edit/#history' }
            : { kind: 'role_rejected', title: `${role.role} at ${role.server} is no longer verified`, text: note || 'Check the role details and save it again to resubmit.', link: '/edit/#history' });
        }
        await log(me, `role-${body.state}`, { targetHandle: handle, targetId: id, role: `${role.role} at ${role.server}`, note });
        return json({ ok: true });
      }
      case 'feature':
      case 'unfeature': {
        const key = `featured/staff/${id}`;
        if (body.action === 'unfeature') { await s.delete(key); await log(me, 'unfeature-staff', { targetHandle: handle }); return json({ ok: true }); }
        if (user.status !== 'published') return fail(409, 'That card is not published.');
        const prev = await s.get(key, { type: 'json' });
        const days = Math.min(400, Math.max(1, Math.round(+body.days || 30)));
        const until = new Date(Math.max(Date.now(), Date.parse(prev?.until) || 0) + days * DAY).toISOString();
        await s.setJSON(key, { until, by: me, at: now() });
        await notify(id, { kind: 'featured', title: 'Your card is featured on Explore', text: `Until ${until.slice(0, 10)}.`, link: '/explore/' });
        await log(me, 'feature-staff', { targetHandle: handle, days });
        return json({ ok: true, until });
      }
      case 'delete': {
        if (id === me) return fail(409, "You can't delete your own account from here. Use Settings in the editor.");
        if (String(body.confirm || '').trim().replace(/^@/, '').toLowerCase() !== (handle || id)) return fail(422, `Type ${handle ? '@' + handle : 'the account ID'} to confirm.`);
        await deleteAccount(id, acc);
        await log(me, 'delete-account', { targetHandle: handle, targetId: id, note });
        return json({ ok: true });
      }
      default:
        return fail(400, 'Unknown action.');
    }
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
