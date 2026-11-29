// Turns an RYCP export into StaffCard storage records. Pure: no I/O, so it can be tested and dry-run.
//
// existing: { users: Set<discordId>, handles: Set<handleKey> } already on StaffCard (never overwritten)
// returns:  { records: [{ key, value, onlyIfNew? }], redirects: [{ from, to }], report }
import { RESERVED_HANDLES, cleanAppearance, cleanContent, handleKey, handleProblem, isRoleDate } from '../public/js/shared.mjs';
import { roleSig } from '../server/review.mjs';

const parseJSON = (v, fallback) => { if (Array.isArray(v) || (v && typeof v === 'object')) return v; try { return JSON.parse(v); } catch { return fallback; } };
const iso = (v) => { const d = new Date(String(v || '').replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(v || '')) ? '' : 'Z')); return Number.isNaN(+d) ? new Date().toISOString() : d.toISOString(); };
const pad = (n) => String(n).padStart(2, '0');

/** RYCP dates come as "2026-05", "2026-05-14", "14/05/2026", "05/2026", "May 2026"... -> "YYYY-MM[-DD]" or "". */
export function normalizeDate(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?/))) {
    const out = `${m[1]}-${pad(m[2])}${m[3] ? `-${pad(m[3])}` : ''}`;
    return isRoleDate(out) ? out : isRoleDate(out.slice(0, 7)) ? out.slice(0, 7) : '';
  }
  if ((m = s.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})$/))) { const out = `${m[3]}-${pad(m[2])}-${pad(m[1])}`; return isRoleDate(out) ? out : ''; }
  if ((m = s.match(/^(\d{1,2})[./](\d{4})$/))) { const out = `${m[2]}-${pad(m[1])}`; return isRoleDate(out) ? out : ''; }
  const d = new Date(s);
  return Number.isNaN(+d) ? '' : `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

export function mapAvailability(v) {
  const s = String(v || '').toLowerCase();
  if (/not available|unavailable|closed|no longer/.test(s)) return 'unavailable';
  if (/busy|limited|part[- ]time|occasional/.test(s)) return 'busy';
  if (/paid|commission|hire me|for hire|rates?/.test(s)) return 'paid';
  return 'open';
}

const roleState = (status) => {
  const s = String(status || '').toLowerCase();
  if (/^(verified|approved)$|_verified$/.test(s)) return 'verified'; // RYCP uses 'management_verified'
  if (/reject|denied|declined|revoked|removed/.test(s)) return 'rejected';
  return 'in_review'; // self_reported, pending, submitted... -> our team reviews them
};
const isApproved = (s) => /^(approved|verified|accepted|published|active)$/i.test(String(s || ''));
const isPending = (s) => /^(pending|in_review|proof_requested|waiting|submitted|open)$/i.test(String(s || ''));

function discordAvatarHash(url, id) {
  const m = String(url || '').match(/cdn\.discordapp\.com\/avatars\/(\d+)\/([a-z0-9_]+)\./i);
  return m && m[1] === id ? m[2] : null;
}

function asList(v) { const a = parseJSON(v, []); return Array.isArray(a) ? a : []; }

/** Picks a unique, valid handle: custom slug -> username -> display name -> fallback, with a suffix if taken. */
function pickHandle(p, taken) {
  const norm = (s) => handleKey(s).replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
  const candidates = [p.custom_slug, p.username, p.display_name].map(norm).filter(Boolean);
  for (const c of candidates) if (!handleProblem(c) && !taken.has(c)) return c;
  const base = (candidates.find((c) => c.length >= 2) || 'member').slice(0, 26);
  for (let i = 2; i < 1000; i++) {
    const c = `${base}-${i}`.replace(/^-+/, '');
    if (!handleProblem(c) && !taken.has(c)) return c;
  }
  return `member-${p.discord_id.slice(-8)}`;
}

// opts.includeRoles (default true): set to false to bring over profiles and vouches only,
// so members add their staff roles themselves and those go through StaffCard's own review.
export function transform(exp, existing = { users: new Set(), handles: new Set() }, now = new Date().toISOString(), opts = {}) {
  const T = exp.tables || {};
  const report = { profiles: 0, skippedInactive: 0, skippedExisting: 0, roles: 0, rolesVerified: 0, rolesInReview: 0, rolesRejected: 0,
    vouchesApproved: 0, vouchesPending: 0, vouchesImported: 0, vouchesSkipped: 0, handleChanges: [], warnings: [], statusValues: {} };
  const seen = (k, v) => { report.statusValues[k] ??= {}; report.statusValues[k][v] = (report.statusValues[k][v] || 0) + 1; };
  const records = [], redirects = [];
  const taken = new Set([...existing.handles, ...RESERVED_HANDLES]);
  const people = new Map(); // discordId -> { handle, name, migrated }

  // --- profiles -> users + content + appearance ---
  for (const p of T.profiles || []) {
    seen('profiles.account_status', p.account_status);
    seen('profiles.portfolio_type', p.portfolio_type);
    const id = String(p.discord_id || '');
    if (!/^\d{5,25}$/.test(id)) { report.warnings.push(`profile with odd id skipped: ${id}`); continue; }
    if (p.portfolio_type === 'server') { report.warnings.push(`server listing skipped: ${p.display_name}`); continue; }
    if (String(p.account_status || 'active') !== 'active') { report.skippedInactive++; continue; }
    if (existing.users.has(id)) { report.skippedExisting++; people.set(id, { existing: true, name: p.display_name || p.username }); continue; }

    const handle = pickHandle(p, taken);
    taken.add(handle);
    const oldSlug = String(p.custom_slug || id);
    if (handleKey(oldSlug) !== handle) report.handleChanges.push(`${oldSlug} -> ${handle}`);
    redirects.push({ from: `/${oldSlug}`, to: `/u/${handle}` });
    if (p.custom_slug && p.custom_slug !== id) redirects.push({ from: `/${id}`, to: `/u/${handle}` });

    const links = asList(p.links).map((l) => (typeof l === 'string' ? { label: '', url: l } : { label: l.label || l.title || l.name || '', url: l.url || l.href || '' }));
    const specialties = asList(p.skills).map((s) => (typeof s === 'string' ? s : s?.name || s?.label || '')).filter(Boolean);
    const { content } = cleanContent({
      displayName: p.display_name || p.username, headline: p.headline, bio: p.bio,
      availability: mapAvailability(p.availability), specialties, links, roles: [],
    });
    people.set(id, { handle, name: content.displayName, content, migrated: true });
    records.push({ key: `users/${id}`, value: {
      discordId: id, discordUsername: p.username || content.displayName, globalName: p.display_name || null,
      discordAvatar: discordAvatarHash(p.avatar_url, id), handle, status: 'published', intent: 'staff',
      createdAt: iso(p.updated_at), publishedAt: now, updatedAt: now, onboardedAt: now,
      migratedFrom: { system: 'rycp', slug: oldSlug, at: now },
    } });
    records.push({ key: `handles/${handle}`, value: { discordId: id, handle, claimedAt: now }, onlyIfNew: true });
    records.push({ key: `appearance/${id}`, value: cleanAppearance({}) });
    report.profiles++;
  }

  // --- experiences -> roles + verification + review queue ---
  // Cards hold up to 15 roles: keep verified ones first, then the most recent.
  const candidates = new Map(); // userId -> [{ role, state, e }]
  for (const e of opts.includeRoles === false ? [] : T.experiences || []) {
    seen('experiences.verification_status', e.verification_status);
    const person = people.get(String(e.user_id));
    if (!person) continue;
    // No start date on RYCP: use the month the role was added (never a made-up exact day).
    const start = normalizeDate(e.start_date) || normalizeDate(e.created_at).slice(0, 7);
    const role = {
      id: `rycpx${String(e.id).padStart(4, '0')}`.slice(0, 24),
      server: String(e.server_name || '').trim().slice(0, 40) || 'Unknown server',
      role: String(e.role_name || '').trim().slice(0, 40) || 'Staff',
      start, end: /present|current|now/i.test(String(e.end_date || '')) ? '' : normalizeDate(e.end_date),
      members: null, summary: String(e.responsibilities || '').replace(/\s+/g, ' ').trim().slice(0, 240),
    };
    if (role.end && role.end.slice(0, 7) < role.start.slice(0, 7)) role.end = '';
    const list = candidates.get(String(e.user_id)) || [];
    list.push({ role, state: roleState(e.verification_status), e });
    candidates.set(String(e.user_id), list);
  }
  const rank = (x) => (x.state === 'verified' ? 0 : x.state === 'in_review' ? 1 : 2);
  const queueItem = (uid, person, role, e) => ({ key: `queue/role/${uid}:${role.id}`, value: { kind: 'role', ownerId: uid, roleId: role.id,
    handle: person.handle || null, displayName: person.name, server: role.server, role: role.role, start: role.start, end: role.end,
    members: null, summary: role.summary, submittedAt: iso(e.updated_at || e.created_at), source: 'rycp' } });

  for (const [uid, list] of candidates) {
    const person = people.get(uid);
    list.sort((a, b) => rank(a) - rank(b) || b.role.start.localeCompare(a.role.start));
    const kept = list.slice(0, 15);
    if (list.length > 15) report.warnings.push(`${person.handle || uid}: ${list.length} roles on RYCP, kept the 15 most relevant (verified first, then newest)`);
    const count = (x) => { report.roles++; if (x.state === 'verified') report.rolesVerified++; else if (x.state === 'rejected') report.rolesRejected++; else report.rolesInReview++; };

    if (person.existing) {
      // Accounts already on StaffCard: roles are appended at import time if the card doesn't have them yet.
      records.push({ key: `merge-roles/${uid}`, mergeRoles: kept.map(({ role, state, e }) => ({ role, state, queue: state === 'in_review' ? queueItem(uid, person, role, e) : null })) });
      report.mergeRoles = (report.mergeRoles || 0) + kept.length;
      continue;
    }
    const v = { roles: {}, sigs: {}, notes: {} };
    for (const x of kept) {
      v.roles[x.role.id] = x.state; v.sigs[x.role.id] = roleSig(x.role);
      if (x.state === 'verified') v.notes[x.role.id] = 'Verified on RYCP';
      if (x.state === 'in_review') records.push(queueItem(uid, person, x.role, x.e));
      count(x);
    }
    person.roles = kept.map((x) => x.role);
    person.verification = v;
  }
  for (const [id, person] of people) {
    if (!person.migrated) continue;
    const { content } = cleanContent({ ...person.content, roles: person.roles || [] });
    records.push({ key: `content/${id}`, value: content });
    records.push({ key: `verification/${id}`, value: person.verification || { roles: {}, sigs: {}, notes: {} } });
  }

  // --- reviews + legacy vouches -> vouches (approved / imported) and the review queue ---
  const vouches = new Map(); // targetId -> approved[]
  const push = (t, v) => { const a = vouches.get(t) || []; a.push(v); vouches.set(t, a); };
  const nameOf = (id, fallback) => people.get(String(id))?.name || fallback || 'Discord user';
  const handleOf = (id) => people.get(String(id))?.handle || null;
  for (const r of T.reviews || []) {
    seen('reviews.status', r.status);
    const target = String(r.target_id);
    if (!people.has(target)) { report.vouchesSkipped++; continue; }
    const text = String(r.message || '').trim().slice(0, 500);
    const rating = Math.max(1, Math.min(5, Math.round(+r.stars || 5)));
    if (!text || String(r.reviewer_id) === target) { report.vouchesSkipped++; continue; }
    if (isApproved(r.status)) {
      push(target, { id: `rycp-r${r.id}`, author: r.reviewer_name || nameOf(r.reviewer_id), authorId: String(r.reviewer_id), authorHandle: handleOf(r.reviewer_id), rating, text, date: iso(r.reviewed_at || r.created_at) });
      records.push({ key: `vouchedby/${target}:${r.reviewer_id}`, value: { at: iso(r.created_at), from: 'rycp' }, onlyIfNew: true });
      report.vouchesApproved++;
    } else if (isPending(r.status)) {
      const id = `vrycp${r.id}`;
      records.push({ key: `queue/vouch/${id}`, value: { kind: 'vouch', id, targetId: target, targetHandle: handleOf(target), targetName: nameOf(target),
        authorId: String(r.reviewer_id), authorName: r.reviewer_name || nameOf(r.reviewer_id), authorHandle: handleOf(r.reviewer_id),
        rating, text, createdAt: iso(r.created_at), source: 'rycp' } });
      records.push({ key: `vouchedby/${target}:${r.reviewer_id}`, value: { at: iso(r.created_at), from: 'rycp' }, onlyIfNew: true });
      report.vouchesPending++;
    } else report.vouchesSkipped++;
  }
  for (const v of T.vouches || []) {
    seen('vouches.status', v.status);
    const target = String(v.recipient_id);
    if (!people.has(target) || !isApproved(v.status) || !String(v.message || '').trim()) { report.vouchesSkipped++; continue; }
    push(target, { id: `rycp-v${v.id}`, author: nameOf(v.reviewer_id), authorId: String(v.reviewer_id), authorHandle: handleOf(v.reviewer_id),
      rating: Math.max(1, Math.min(5, Math.round(+v.stars || 5))), text: String(v.message).trim().slice(0, 500), date: iso(v.created_at), imported: true });
    report.vouchesImported++;
  }
  for (const [target, list] of vouches) {
    list.sort((a, b) => (a.imported === b.imported ? b.date.localeCompare(a.date) : a.imported ? 1 : -1));
    // Existing StaffCard accounts: their vouch record is merged at import time (see import-to-d1.mjs).
    records.push({ key: `vouches/${target}`, value: { approved: list }, mergeVouches: !!people.get(target)?.existing });
  }
  return { records, redirects, report };
}
