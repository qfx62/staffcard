// Vouching for someone else's card.
//   GET  /api/vouch?handle=x                 can the current visitor vouch for @x?
//   POST /api/vouch {handle, rating, text}   submit a vouch; it waits in the review queue
import { VOUCH, cleanVouch, handleKey, handleProblem } from '../public/js/shared.mjs';
import { fail, json, loadAccount, ownerOfHandle, randomToken, sameOrigin, sessionUser, store } from './server.mjs';

async function readJson(req) {
  if (+(req.headers.get('content-length') || 0) > 8_000) return null;
  try { return await req.json(); } catch { return null; }
}

async function target(handle) {
  const h = handleKey(handle);
  if (handleProblem(h)) return null;
  const id = await ownerOfHandle(h);
  if (!id) return null;
  const acc = await loadAccount(id);
  return acc && acc.user.status === 'published' ? { id, h, acc } : null;
}

export default async (req) => {
  const url = new URL(req.url);
  const me = sessionUser(req);

  if (req.method === 'GET') {
    const t = await target(url.searchParams.get('handle'));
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
  const t = await target(body.handle);
  if (!t) return fail(404, 'Card not found.');
  if (t.id === me) return fail(403, "You can't vouch for yourself.");
  const { vouch, error } = cleanVouch(body);
  if (error) return fail(422, error);

  const s = store();
  const author = await loadAccount(me);
  if (!author) return fail(401, 'Sign in with Discord to leave a vouch.');

  // Daily limit per author.
  const day = new Date().toISOString().slice(0, 10);
  const rate = (await s.get(`vrate/${me}`, { type: 'json' })) || {};
  const count = rate.day === day ? rate.count : 0;
  if (count >= VOUCH.perDay) return fail(429, `You can leave up to ${VOUCH.perDay} vouches a day. Try again tomorrow.`);

  // One vouch per author per card, claimed atomically.
  const res = await s.setJSON(`vouchedby/${t.id}:${me}`, { at: new Date().toISOString() }, { onlyIfNew: true });
  if (!res?.modified) return fail(409, `You've already vouched for @${t.h}.`);

  const id = `v${Date.now().toString(36)}${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  await s.setJSON(`queue/vouch/${id}`, {
    kind: 'vouch', id, targetId: t.id, targetHandle: t.h, targetName: t.acc.content.displayName,
    authorId: me, authorName: author.content.displayName || author.user.globalName || author.user.discordUsername,
    authorHandle: author.user.status === 'published' ? author.user.handle : null,
    rating: vouch.rating, text: vouch.text, createdAt: new Date().toISOString(),
  });
  await s.setJSON(`vrate/${me}`, { day, count: count + 1 });
  return json({ ok: true, message: 'Thanks! Your vouch is waiting for review and appears on the card once approved.' });
};
