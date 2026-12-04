// Notifications on the member dashboard (the bell).
//   notif/{id}/{13-digit ms}-{rand}   { kind, title, text, link, at }
//   notif/{id}/likes-{YYYY-MM-DD}     one running "N people liked your card today" per day
//   notifseen/{id}                    { at } everything older is read
//
//   GET  /api/notifications                  latest 40 + unread count
//   POST /api/notifications {action:'read'}  mark all read
import { fail, json, randomToken, sameOrigin, sessionUser, store } from './server.mjs';

const KEEP = 80;
const clip = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** Adds a notification. Never throws: a failed notification must not break the action that caused it. */
export async function notify(userId, { kind, title, text = '', link = null }) {
  if (!userId) return;
  try {
    const key = `notif/${userId}/${String(Date.now()).padStart(13, '0')}-${randomToken(3).replace(/[^a-zA-Z0-9]/g, '')}`;
    await store().setJSON(key, { kind, title: clip(title, 120), text: clip(text, 300), link, at: new Date().toISOString() });
  } catch (err) { console.error('notify failed', kind, err); }
}

/** Likes are grouped per day so a popular card doesn't flood the bell. */
export async function notifyLike(userId, likerName) {
  try {
    const s = store(), day = new Date().toISOString().slice(0, 10), key = `notif/${userId}/likes-${day}`;
    const prev = await s.get(key, { type: 'json' });
    const n = (prev?.count || 0) + 1;
    await s.setJSON(key, { kind: 'like', count: n, at: new Date().toISOString(), link: null,
      title: n === 1 ? `${clip(likerName, 40) || 'Someone'} liked your card` : `${n} people liked your card today`, text: '' });
  } catch (err) { console.error('notify like failed', err); }
}

async function load(id) {
  const s = store();
  const rows = await s.list(`notif/${id}/`, { limit: 1000 });
  const items = rows.map((r) => ({ id: r.key.slice(`notif/${id}/`.length), ...r.value })).sort((a, b) => (a.at < b.at ? 1 : -1));
  if (items.length > KEEP) await Promise.all(items.slice(KEEP).map((n) => s.delete(`notif/${id}/${n.id}`)));
  return items.slice(0, KEEP);
}

export default async (req) => {
  const id = sessionUser(req);
  if (!id) return fail(401, 'Sign in first.');
  const s = store();
  if (req.method === 'GET') {
    const [items, seen] = await Promise.all([load(id), s.get(`notifseen/${id}`, { type: 'json' })]);
    const since = seen?.at || '';
    return json({ items: items.slice(0, 40).map((n) => ({ ...n, unread: n.at > since })), unread: items.filter((n) => n.at > since).length });
  }
  if (req.method === 'POST') {
    if (!sameOrigin(req)) return fail(403, 'Cross-site request blocked.');
    await s.setJSON(`notifseen/${id}`, { at: new Date().toISOString() });
    return json({ ok: true, unread: 0 });
  }
  return fail(405, 'Method not allowed.');
};
