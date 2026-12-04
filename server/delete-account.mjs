// "Delete my account" (Settings → Danger zone). Removes everything StaffCard stores about a member,
// as the privacy policy promises: account, card, handle, uploads, likes, pending reviews, and the
// vouches they wrote on other cards. The review log keeps its minimal record (see the privacy policy).
import { emit } from './events.mjs';
import { store } from './server.mjs';

const each = async (rows, fn) => { for (const r of rows) await fn(r); };

export async function deleteAccount(id, acc) {
  const s = store();
  const handle = acc?.user?.handle;

  // Uploaded server logos on their roles.
  await each((acc?.content?.roles || []).filter((r) => r.logo), (r) => s.delete(`logos/${r.logo}`));

  // Queue items about them or written by them.
  const queue = await s.list('queue/', { limit: 10000 });
  await each(queue.filter(({ value: v }) => v && (v.ownerId === id || v.targetId === id || v.authorId === id)), ({ key }) => s.delete(key));

  // Vouches they wrote on other cards.
  const vouchRecs = await s.list('vouches/', { limit: 10000 });
  await each(vouchRecs, async ({ key, value }) => {
    if (key === `vouches/${id}`) return;
    const approved = value?.approved || [];
    const kept = approved.filter((v) => v.authorId !== id);
    if (kept.length !== approved.length) await s.setJSON(key, { ...value, approved: kept });
  });
  const vouchedBy = await s.list('vouchedby/', { limit: 20000 });
  await each(vouchedBy.filter(({ key }) => key.startsWith(`vouchedby/${id}:`) || key.endsWith(`:${id}`)), ({ key }) => s.delete(key));

  // Likes they received and likes they gave.
  await each(await s.list(`likes/${id}:`, { limit: 100000 }), async ({ key }) => {
    await s.delete(key);
    await s.delete(`likesby/${key.slice(key.indexOf(':') + 1)}:${id}`);
  });
  await each(await s.list(`likesby/${id}:`, { limit: 100000 }), async ({ key }) => {
    await s.delete(key);
    await s.delete(`likes/${key.slice(key.indexOf(':') + 1)}:${id}`);
  });

  // Notifications, the "liked once" markers, reports, server listings and featured spots.
  await each(await s.list(`notif/${id}/`, { limit: 10000 }), ({ key }) => s.delete(key));
  await each(await s.list('likenotified/', { limit: 200000 }), ({ key }) => (key.startsWith(`likenotified/${id}:`) || key.endsWith(`:${id}`) ? s.delete(key) : null));
  await each(await s.list('reportedby/', { limit: 20000 }), ({ key }) => (key.startsWith(`reportedby/${id}:`) || key.endsWith(`:${id}`) ? s.delete(key) : null));
  await each(await s.list('reports/', { limit: 20000 }), ({ key, value }) => (value?.targetId === id || value?.reporterId === id ? s.delete(key) : null));
  await each(await s.list('listings/', { limit: 20000 }), ({ key, value }) => (value?.ownerId === id ? s.delete(key) : null));
  await each(await s.list('featurereq/', { limit: 20000 }), ({ key, value }) => (value?.userId === id ? s.delete(key) : null));
  await s.delete(`featured/staff/${id}`);
  await each(await s.list('vouchrejected/', { limit: 20000 }), ({ key, value }) => (value?.targetId === id || value?.authorId === id ? s.delete(key) : null));

  // The account itself.
  if (handle) await s.delete(`handles/${handle}`);
  for (const k of ['users', 'content', 'appearance', 'verification', 'vouches', 'avatars', 'covers', 'vrate', 'logorate', 'likerate', 'notifseen', 'permcache', 'reportrate', 'listrate']) {
    await s.delete(`${k}/${id}`);
  }
  await emit('account_deleted', { discordId: id, handle: handle || null });
}
