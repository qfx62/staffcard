// Likes on public cards: any signed-in Discord user can like someone else's published card once.
//   GET  /api/like?handle=x           { count, liked, self, signedIn }
//   POST /api/like {handle, like}     like (true) or take the like back (false)
// Storage: likes/{cardOwner}:{liker} (created with onlyIfNew, so one like per person) and
// likesby/{liker}:{cardOwner} (so deleting an account can find the likes it gave).
import { findTarget } from './vouch.mjs';
import { notifyLike } from './notify.mjs';
import { fail, json, loadAccount, sameOrigin, sessionUser, store } from './server.mjs';

const PER_DAY = 300; // likes + unlikes per person per day, against scripts

export async function countLikes(id) {
  const s = store();
  if (s.count) return s.count(`likes/${id}:`);
  return (await s.list(`likes/${id}:`, { limit: 1e6 })).length;
}

async function readJson(req) {
  if (+(req.headers.get('content-length') || 0) > 2_000) return null;
  try { return await req.json(); } catch { return null; }
}

export default async (req) => {
  const me = sessionUser(req);
  const s = store();

  if (req.method === 'GET') {
    const t = await findTarget({ handle: new URL(req.url).searchParams.get('handle') });
    if (!t) return fail(404, 'Card not found.');
    const liked = me && me !== t.id ? !!(await s.get(`likes/${t.id}:${me}`, { type: 'json' })) : false;
    return json({ count: await countLikes(t.id), liked, self: me === t.id, signedIn: !!me });
  }

  if (req.method !== 'POST') return fail(405, 'Method not allowed.');
  if (!sameOrigin(req)) return fail(403, 'Cross-site request blocked.');
  if (!me || !(await loadAccount(me))) return fail(401, 'Sign in with Discord to like cards.');
  const body = await readJson(req);
  if (!body) return fail(400, 'Nothing to send.');
  const t = await findTarget({ handle: body.handle });
  if (!t) return fail(404, 'Card not found.');
  if (t.id === me) return fail(403, "You can't like your own card.");

  const day = new Date().toISOString().slice(0, 10);
  const rate = (await s.get(`likerate/${me}`, { type: 'json' })) || {};
  const used = rate.day === day ? rate.count : 0;
  if (used >= PER_DAY) return fail(429, 'Slow down a little. Try again tomorrow.');
  await s.setJSON(`likerate/${me}`, { day, count: used + 1 });

  const at = new Date().toISOString();
  if (body.like === false) {
    await s.delete(`likes/${t.id}:${me}`);
    await s.delete(`likesby/${me}:${t.id}`);
  } else {
    const res = await s.setJSON(`likes/${t.id}:${me}`, { at }, { onlyIfNew: true });
    if (res?.modified) {
      await s.setJSON(`likesby/${me}:${t.id}`, { at });
      // Tell the owner once per person (liking, unliking and liking again doesn't ping them twice).
      const first = await s.setJSON(`likenotified/${t.id}:${me}`, { at }, { onlyIfNew: true });
      if (first?.modified) {
        const liker = await loadAccount(me);
        await notifyLike(t.id, liker?.content.displayName || liker?.user.globalName || liker?.user.discordUsername);
      }
    }
  }
  return json({ count: await countLikes(t.id), liked: body.like !== false });
};
