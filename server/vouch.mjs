// Vouching for someone else's card.
//   GET  /api/vouch?handle=x                 can the current visitor vouch for @x?
//   POST /api/vouch {handle, rating, text}   submit a vouch; it waits in the review queue
// The Discord bot submits through submitVouch() too (see bot-api.mjs), so both follow the same rules.
import { VOUCH, cleanVouch, handleKey, handleFormatProblem } from '../public/js/shared.mjs';
import { emit } from './events.mjs';
import { notify } from './notify.mjs';
import { cleanAvatarUrl } from './vouch-authors.mjs';
import { fail, json, loadAccount, ownerOfHandle, randomToken, sameOrigin, sessionUser, store } from './server.mjs';

async function readJson(req) {
  if (+(req.headers.get('content-length') || 0) > 8_000) return null;
  try { return await req.json(); } catch { return null; }
}

/** A published card by handle or Discord ID, or null. */
export async function findTarget({ handle, discordId }) {
  let id = null, h = null;
  if (handle) {
    h = handleKey(handle);
    if (handleFormatProblem(h)) return null;
    id = await ownerOfHandle(h);
  } else if (/^\d{5,25}$/.test(String(discordId || ''))) id = String(discordId);
  if (!id) return null;
  const acc = await loadAccount(id);
  return acc && acc.user.status === 'published' && !acc.user.suspended ? { id, h: acc.user.handle, acc } : null;
}

/**
 * Shared rules for every vouch (website and Discord): no self-vouching, one per author per card
 * (atomic), a daily limit, length and rating checks. Returns { ok, status, error?, message? }.
 */
export async function submitVouch({ target, authorId, authorName, authorUsername, authorAvatar, rating, text, source = 'web' }) {
  if (!target) return { ok: false, status: 404, error: 'That card was not found or is not published.' };
  if (target.id === authorId) return { ok: false, status: 403, error: "You can't vouch for yourself." };
  const { vouch, error } = cleanVouch({ rating, text });
  if (error) return { ok: false, status: 422, error };

  const s = store();
  const day = new Date().toISOString().slice(0, 10);
  const rate = (await s.get(`vrate/${authorId}`, { type: 'json' })) || {};
  const count = rate.day === day ? rate.count : 0;
  if (count >= VOUCH.perDay) return { ok: false, status: 429, error: `You can leave up to ${VOUCH.perDay} vouches a day. Try again tomorrow.` };

  const res = await s.setJSON(`vouchedby/${target.id}:${authorId}`, { at: new Date().toISOString(), from: source }, { onlyIfNew: true });
  if (!res?.modified) return { ok: false, status: 409, error: `You've already vouched for @${target.h}.` };

  const author = await loadAccount(authorId);
  const id = `v${Date.now().toString(36)}${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  const item = {
    kind: 'vouch', id, targetId: target.id, targetHandle: target.h, targetName: target.acc.content.displayName,
    authorId, authorName: String(author?.content.displayName || authorName || 'Discord user').slice(0, 64),
    authorHandle: author?.user.status === 'published' ? author.user.handle : null,
    authorUsername: String(author?.user.discordUsername || authorUsername || '').slice(0, 40) || null,
    authorAvatar: cleanAvatarUrl(authorAvatar),
    rating: vouch.rating, text: vouch.text, createdAt: new Date().toISOString(), source,
  };
  await s.setJSON(`queue/vouch/${id}`, item);
  await s.setJSON(`vrate/${authorId}`, { day, count: count + 1 });
  await notify(target.id, { kind: 'vouch_pending', title: `${item.authorName} left you a vouch`, text: 'Our team is reviewing it. It shows on your card once approved.', link: '/edit/#vouches' });
  await emit('vouch_submitted', { key: `queue/vouch/${id}`, targetId: target.id, targetHandle: target.h, authorId, rating: vouch.rating, source });
  return { ok: true, status: 200, message: 'Thanks! Your vouch is waiting for review and appears on the card once approved.' };
}

export default async (req) => {
  const url = new URL(req.url);
  const me = sessionUser(req);

  if (req.method === 'GET') {
    const t = await findTarget({ handle: url.searchParams.get('handle') });
    if (!t) return fail(404, 'Card not found.');
    if (!me) return json({ signedIn: false, canVouch: false });
    if (me === t.id) return json({ signedIn: true, canVouch: false, reason: 'self' });
    const done = await store().get(`vouchedby/${t.id}:${me}`, { type: 'json' });
    return json({ signedIn: true, canVouch: !done, reason: done ? 'already' : null });
  }

  if (req.method !== 'POST') return fail(405, 'Method not allowed.');
  if (!sameOrigin(req)) return fail(403, 'Cross-site request blocked.');
  if (!me) return fail(401, 'Sign in with Discord to leave a vouch.');
  const body = await readJson(req);
  if (!body) return fail(400, 'Nothing to send.');
  if (!(await loadAccount(me))) return fail(401, 'Sign in with Discord to leave a vouch.');
  const r = await submitVouch({ target: await findTarget({ handle: body.handle }), authorId: me, rating: body.rating, text: body.text });
  return r.ok ? json({ ok: true, message: r.message }) : fail(r.status, r.error);
};
