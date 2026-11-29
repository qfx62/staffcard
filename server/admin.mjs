// Staff review API (staff only: Discord IDs in STAFF_DISCORD_IDS).
//   GET  /api/admin/queue                       roles and vouches waiting for review
//   POST /api/admin/review {key, decision, note} approve | reject one item
import { fail, json, sameOrigin, sessionUser, siteConfig, store, urlFor } from './server.mjs';
import { decide, isStaff } from './review.mjs';

export default async (req) => {
  const me = sessionUser(req);
  if (!me) return fail(401, 'Sign in first.');
  if (!isStaff(me)) return fail(403, 'This page is only for StaffCard staff.');
  const { pathname } = new URL(req.url);

  if (pathname === '/api/admin/queue' && req.method === 'GET') {
    const items = await store().list('queue/');
    const withLink = (v) => ({ ...v, url: v.handle || v.targetHandle ? urlFor(v.handle || v.targetHandle, req) : null });
    return json({
      roles: items.filter((i) => i.value.kind === 'role').map((i) => ({ key: i.key, ...withLink(i.value) })),
      vouches: items.filter((i) => i.value.kind === 'vouch').map((i) => ({ key: i.key, ...withLink(i.value) })),
      origin: siteConfig(req).origin,
    });
  }

  if (pathname === '/api/admin/review' && req.method === 'POST') {
    if (!sameOrigin(req)) return fail(403, 'Cross-site request blocked.');
    let body; try { body = await req.json(); } catch { body = null; }
    if (!body || !['approve', 'reject'].includes(body.decision)) return fail(400, 'Choose approve or reject.');
    const r = await decide(String(body.key || ''), body.decision, body.note, me);
    return r.ok ? json({ ok: true }) : fail(409, r.error);
  }

  return fail(404, 'Not found.');
};
