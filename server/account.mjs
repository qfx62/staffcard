// Member API.
//   GET  /api/me                    current account (401 when signed out)
//   GET  /api/handle?h=name         is a handle available?
//   POST /api/handle {handle}       claim a handle (once)
//   PUT  /api/profile {content}     save the draft content
//   POST /api/profile {action}      publish | unpublish
//   DELETE /api/me {confirm}        delete the account (Settings → Danger zone)
import { INTENTS, cleanAppearance, cleanContent, handleKey, handleProblem, onboardingContent } from '../public/js/shared.mjs';
import { accountView, clearSessionCookie, fail, json, loadAccount, ownerOfHandle, sameOrigin, sessionUser, siteConfig, store, urlFor } from './server.mjs';
import { deleteAccount } from './delete-account.mjs';
import { countLikes } from './like.mjs';
import { perms } from './perms.mjs';
import { syncRoles } from './review.mjs';
import { settleRoleInvites } from './role-invites.mjs';
import { settleLogos } from './server-logo.mjs';
import { withAuthors } from './vouch-authors.mjs';
import { emit } from './events.mjs';

async function readJson(req) {
  if (+(req.headers.get('content-length') || 0) > 64_000) return null;
  try { return await req.json(); } catch { return null; }
}

export default async (req) => {
  const { pathname, searchParams } = new URL(req.url);
  const method = req.method;
  const id = sessionUser(req);

  if (method !== 'GET' && !sameOrigin(req)) return fail(403, 'Cross-site request blocked.');

  /* ---- /api/handle ---- */
  if (pathname === '/api/handle') {
    if (method === 'GET') {
      const h = handleKey(searchParams.get('h'));
      const problem = handleProblem(h);
      if (problem) return json({ handle: h, available: false, reason: problem });
      const owner = await ownerOfHandle(h);
      return json({ handle: h, available: !owner || owner === id, reason: owner && owner !== id ? 'That handle is taken.' : null, url: urlFor(h, req) });
    }
    if (method === 'POST') {
      if (!id) return fail(401, 'Sign in first.');
      const body = await readJson(req);
      const h = handleKey(body?.handle);
      const problem = handleProblem(h);
      if (problem) return fail(422, problem);
      const s = store();
      const user = await s.get(`users/${id}`, { type: 'json' });
      if (!user) return fail(401, 'Sign in first.');
      if (user.handle) return fail(409, 'You already have a handle.', { handle: user.handle });
      // onlyIfNew makes the claim atomic: two people can't both get the same handle.
      const res = await s.setJSON(`handles/${h}`, { discordId: id, handle: h, claimedAt: new Date().toISOString() }, { onlyIfNew: true });
      if (!res?.modified) {
        const owner = await ownerOfHandle(h);
        if (owner !== id) return fail(409, 'That handle is taken.');
      }
      await s.setJSON(`users/${id}`, { ...user, handle: h });
      return json({ handle: h, url: urlFor(h, req) });
    }
    return fail(405, 'Method not allowed.');
  }

  if (!id) return fail(401, 'Sign in first.');
  const acc = await loadAccount(id);
  if (!acc) return fail(401, 'Sign in first.');

  /* ---- /api/me ---- */
  if (pathname === '/api/me' && method === 'GET') {
    // The dashboard shows who vouched (name, @handle, picture), like the public card.
    const approved = await withAuthors(acc.vouches?.approved, siteConfig(req).origin, 200);
    const p = await perms(id);
    return json({ ...accountView({ ...acc, vouches: { ...acc.vouches, approved } }, req), likes: await countLikes(id), team: p.any ? p : null,
      suspended: acc.user.suspended ? { reason: acc.user.suspended.reason || null } : null });
  }

  /* ---- DELETE /api/me {confirm:"delete"}: delete the account and everything on it ---- */
  if (pathname === '/api/me' && method === 'DELETE') {
    const body = await readJson(req);
    if (body?.confirm !== 'delete') return fail(400, 'Confirm the deletion first.');
    await deleteAccount(id, acc);
    return json({ ok: true }, 200, { 'set-cookie': clearSessionCookie() });
  }

  /* ---- /api/onboarding: first-time setup, creates the first draft in one request ---- */
  if (pathname === '/api/onboarding' && method === 'POST') {
    const body = await readJson(req);
    if (!body) return fail(400, 'Nothing to save.');
    const intent = Object.hasOwn(INTENTS, body.intent) ? body.intent : null;
    if (!intent) return fail(422, 'Choose how you\'ll use StaffCard.');
    const { content, errors } = onboardingContent(body, acc.content);
    if (!content.specialties.length) errors.unshift('Pick at least one specialty.');
    if (errors.length) return fail(422, errors[0], { errors });
    const inviteErrors = await settleRoleInvites(acc.content, content);
    if (inviteErrors.length) return fail(422, inviteErrors[0], { errors: inviteErrors, field: 'invite' });

    const s = store();
    let handle = acc.user.handle;
    if (!handle) {
      const h = handleKey(body.handle);
      const problem = handleProblem(h);
      if (problem) return fail(422, problem, { field: 'handle' });
      const res = await s.setJSON(`handles/${h}`, { discordId: id, handle: h, claimedAt: new Date().toISOString() }, { onlyIfNew: true });
      if (!res?.modified && (await ownerOfHandle(h)) !== id) return fail(409, 'That handle was just taken. Try another.', { field: 'handle' });
      handle = h;
    }
    const user = { ...acc.user, handle, intent, onboardedAt: acc.user.onboardedAt || new Date().toISOString() };
    const appearance = cleanAppearance({ ...acc.appearance, theme: body.theme });
    await s.setJSON(`content/${id}`, content);
    await s.setJSON(`appearance/${id}`, appearance);
    await s.setJSON(`users/${id}`, user);
    const verification = await syncRoles({ ...acc, user }, content);
    return json(accountView({ ...acc, user, content, appearance, verification }, req));
  }

  /* ---- /api/profile ---- */
  if (pathname === '/api/profile') {
    const s = store();
    if (method === 'PUT') {
      const body = await readJson(req);
      if (!body?.content) return fail(400, 'Nothing to save.');
      const { content, errors } = cleanContent(body.content);
      // Avatar version is owned by the upload endpoint, not the editor.
      content.avatarVersion = acc.content.avatarVersion || 0;
      if (content.avatar === 'custom' && !content.avatarVersion) content.avatar = 'discord';
      if (errors.length) return fail(422, errors[0], { errors });
      const inviteErrors = await settleRoleInvites(acc.content, content);
      if (inviteErrors.length) return fail(422, inviteErrors[0], { errors: inviteErrors });
      await settleLogos(id, acc.content, content);
      // Appearance is stored on its own, so new style options never touch content or URLs.
      let appearance = body.appearance ? cleanAppearance({ ...acc.appearance, ...body.appearance }) : acc.appearance;
      if (body.appearance) {
        // The cover image version belongs to /api/cover: keep the stored one, and only allow "image" when one was uploaded.
        const stored = cleanAppearance(acc.appearance).cover.v;
        appearance = { ...appearance, cover: { ...appearance.cover, v: stored } };
        if (appearance.cover.kind === 'image' && !stored) appearance.cover.kind = 'none';
      }
      await s.setJSON(`content/${id}`, content);
      if (body.appearance) await s.setJSON(`appearance/${id}`, appearance);
      const verification = await syncRoles(acc, content);
      return json(accountView({ ...acc, content, appearance, verification }, req));
    }
    if (method === 'POST') {
      const body = await readJson(req);
      if (!acc.user.handle) return fail(409, 'Claim a handle first.');
      if (body?.action === 'publish') {
        if (acc.user.suspended) return fail(403, 'Your card was hidden by the StaffCard team. Open a ticket in our Discord to appeal.');
        const { errors } = cleanContent(acc.content);
        if (errors.length) return fail(422, errors[0], { errors });
        const user = { ...acc.user, status: 'published', publishedAt: acc.user.publishedAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
        await s.setJSON(`users/${id}`, user);
        if (acc.user.status !== 'published') await emit('card_published', { discordId: id, handle: user.handle, displayName: acc.content.displayName, first: !acc.user.publishedAt });
        return json(accountView({ ...acc, user }, req));
      }
      if (body?.action === 'unpublish') {
        const user = { ...acc.user, status: 'draft' };
        await s.setJSON(`users/${id}`, user);
        return json(accountView({ ...acc, user }, req));
      }
      return fail(400, 'Unknown action.');
    }
  }

  return fail(404, 'Not found.');
};
