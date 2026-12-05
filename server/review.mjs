// Verification and review queue. StaffCard's own records: members can never write these directly.
//
//   verification/{id}           { roles: {roleId: 'in_review'|'verified'|'rejected'}, sigs: {roleId: sig}, notes: {roleId: text} }
//   vouches/{id}                { approved: [{ id, author, authorId, authorHandle, authorUsername, authorAvatar, rating, text, date }] }
//   queue/role/{ownerId}:{roleId}   role waiting for staff
//   queue/vouch/{vouchId}           vouch waiting for staff
//   vouchedby/{targetId}:{authorId} one vouch per author per card
//   vouchrejected/{vouchId}         a rejected (or later removed) vouch, kept for admins: { ...vouch, status, note, staffId, at }
import { emit } from './events.mjs';
import { notify } from './notify.mjs';
import { env, store } from './server.mjs';

/** Staff are listed by Discord ID in the STAFF_DISCORD_IDS secret (comma separated). */
export function isStaff(discordId) {
  if (!discordId) return false;
  return String(env('STAFF_DISCORD_IDS')).split(/[\s,]+/).filter(Boolean).includes(discordId);
}

// A role's "signature": if any of these change, an earlier decision no longer applies.
export const roleSig = (r) => [r.server, r.role, r.start].map((x) => String(x || '').trim().toLowerCase()).join('|');

/**
 * Called after a member saves content. New or edited roles go to "in review" and into the queue;
 * removed roles leave the queue. Unchanged roles keep their decision (verified stays verified).
 * Returns the updated verification record.
 */
export async function syncRoles(acc, content) {
  const s = store();
  const id = acc.user.discordId;
  const prev = acc.verification || {};
  const v = { roles: { ...(prev.roles || {}) }, sigs: { ...(prev.sigs || {}) }, notes: { ...(prev.notes || {}) } };
  const now = new Date().toISOString();
  const live = new Set(content.roles.map((r) => r.id));
  const writes = [];

  for (const r of content.roles) {
    const sig = roleSig(r);
    if (v.roles[r.id] && v.sigs[r.id] === sig) continue;
    v.roles[r.id] = 'in_review';
    v.sigs[r.id] = sig;
    delete v.notes[r.id];
    writes.push(emit('role_submitted', { ownerId: id, handle: acc.user.handle || null, roleId: r.id, server: r.server, role: r.role }));
    writes.push(s.setJSON(`queue/role/${id}:${r.id}`, {
      kind: 'role', ownerId: id, roleId: r.id, handle: acc.user.handle || null,
      displayName: content.displayName, server: r.server, role: r.role, start: r.start, end: r.end,
      members: r.members, summary: r.summary, submittedAt: now,
      invite: r.invite || null, guildId: r.guildId || null, guildName: r.guildName || null, guildIcon: r.guildIcon || null,
    }));
  }
  for (const roleId of Object.keys(v.roles)) {
    if (live.has(roleId)) continue;
    delete v.roles[roleId]; delete v.sigs[roleId]; delete v.notes[roleId];
    writes.push(s.delete(`queue/role/${id}:${roleId}`));
  }
  writes.push(s.setJSON(`verification/${id}`, v));
  await Promise.all(writes);
  return v;
}

/** Applies a staff decision to one queue item. Returns { ok, error? }. */
export async function decide(key, decision, note, staffId) {
  const s = store();
  if (!/^queue\/(role|vouch)\//.test(key)) return { ok: false, error: 'Unknown item.' };
  const item = await s.get(key, { type: 'json' });
  if (!item) return { ok: false, error: 'Already handled.' };
  const approve = decision === 'approve';
  const cleanNote = String(note || '').trim().slice(0, 300);

  if (item.kind === 'role') {
    const v = (await s.get(`verification/${item.ownerId}`, { type: 'json' })) || { roles: {}, sigs: {}, notes: {} };
    v.notes = v.notes || {};
    if (v.roles?.[item.roleId] === undefined) { await s.delete(key); return { ok: false, error: 'That role was removed by its owner.' }; }
    v.roles[item.roleId] = approve ? 'verified' : 'rejected';
    if (cleanNote) v.notes[item.roleId] = cleanNote; else delete v.notes[item.roleId];
    await s.setJSON(`verification/${item.ownerId}`, v);
    await emit(approve ? 'role_verified' : 'role_rejected', { key, ownerId: item.ownerId, handle: item.handle, roleId: item.roleId,
      server: item.server, role: item.role, note: cleanNote || null, staffId });
    await notify(item.ownerId, approve
      ? { kind: 'role_verified', title: `${item.role} at ${item.server} is verified`, text: 'It now shows a verified tick on your card.', link: '/edit/#history' }
      : { kind: 'role_rejected', title: `${item.role} at ${item.server} needs changes`, text: cleanNote || 'Check the role details and save it again to resubmit.', link: '/edit/#history' });
  } else {
    if (approve) {
      const rec = (await s.get(`vouches/${item.targetId}`, { type: 'json' })) || { approved: [] };
      rec.approved = (rec.approved || []).filter((x) => x.id !== item.id);
      rec.approved.unshift({ id: item.id, author: item.authorName, authorId: item.authorId || null, authorHandle: item.authorHandle || null,
        authorUsername: item.authorUsername || null, authorAvatar: item.authorAvatar || null, rating: item.rating, text: item.text, date: item.createdAt });
      await s.setJSON(`vouches/${item.targetId}`, rec);
    }
    await emit(approve ? 'vouch_approved' : 'vouch_rejected', { key, note: cleanNote || null, targetId: item.targetId, targetHandle: item.targetHandle, targetName: item.targetName,
      authorId: item.authorId, authorName: item.authorName, rating: item.rating, text: approve ? item.text : null, staffId });
    const target = item.targetHandle ? `@${item.targetHandle}` : item.targetName;
    if (approve) {
      await notify(item.targetId, { kind: 'vouch_received', title: `${item.authorName} vouched for you (${item.rating}★)`, text: item.text, link: '/edit/#vouches' });
      await notify(item.authorId, { kind: 'vouch_approved', title: `Your vouch for ${target} was approved`, text: 'It now shows on their card.', link: item.targetHandle ? `/u/${item.targetHandle}` : null });
    } else {
      await s.setJSON(`vouchrejected/${item.id}`, { id: item.id, status: 'rejected', targetId: item.targetId, targetHandle: item.targetHandle || null,
        targetName: item.targetName || null, author: item.authorName, authorId: item.authorId || null, authorHandle: item.authorHandle || null,
        authorUsername: item.authorUsername || null, authorAvatar: item.authorAvatar || null, rating: item.rating, text: item.text,
        date: item.createdAt, note: cleanNote || null, staffId, at: new Date().toISOString() });
      await notify(item.authorId, { kind: 'vouch_rejected', title: `Your vouch for ${target} wasn't approved`, text: cleanNote || 'Vouches need to describe real work you did together.', link: null });
    }
  }
  await s.setJSON(`reviewlog/${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, { key, kind: item.kind, decision: approve ? 'approve' : 'reject', note: cleanNote, staffId, at: new Date().toISOString(),
    authorId: item.authorId || null, ownerId: item.ownerId || item.targetId || null, kept: item.kind === 'vouch' && !approve,
    title: item.kind === 'role' ? `${item.role} at ${item.server}` : `${item.authorName} → ${item.targetHandle ? '@' + item.targetHandle : item.targetName}` });
  await s.delete(key);
  return { ok: true };
}
