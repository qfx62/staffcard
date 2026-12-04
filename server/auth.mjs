// Discord sign-in (OAuth2 authorization code flow, "identify" scope only).
//   GET /api/auth/login     -> Discord consent screen
//   GET /api/auth/callback  -> creates or updates the account, starts the session
//   GET /api/auth/logout    -> ends the session
import { emptyContent } from '../public/js/shared.mjs';
import { clearSessionCookie, cookie, env, randomToken, readCookie, redirect, sessionCookie, siteConfig, store } from './server.mjs';

const STATE = 'sc_oauth';
const NEXT = 'sc_next';
// Where people may be sent back to after signing in (never an outside site).
const safeNext = (v) => (/^\/(u\/[a-z0-9-]{3,32}|admin\/|edit\/|explore\/|explore\/apply\/)$/.test(v || '') ? v : null);
const callbackUrl = (req) => `${siteConfig(req).origin}/api/auth/callback`;
const back = (reason) => redirect(`/signup?error=${encodeURIComponent(reason)}`);

export default async (req, context) => {
  const action = context.params.action;

  if (action === 'logout') return redirect('/', [clearSessionCookie()]);

  if (action === 'login') {
    if (!env('DISCORD_CLIENT_ID') || !env('DISCORD_CLIENT_SECRET') || !env('SESSION_SECRET')) return back('not_configured');
    const state = randomToken(24);
    const url = new URL('https://discord.com/oauth2/authorize');
    url.search = new URLSearchParams({
      client_id: env('DISCORD_CLIENT_ID'),
      response_type: 'code',
      scope: 'identify',
      redirect_uri: callbackUrl(req),
      state,
      prompt: 'none',
    }).toString();
    const next = safeNext(new URL(req.url).searchParams.get('next'));
    return redirect(url.toString(), [cookie(STATE, state, { maxAge: 600 }), cookie(NEXT, next ? encodeURIComponent(next) : '', { maxAge: next ? 600 : 0 })]);
  }

  if (action === 'callback') {
    const q = new URL(req.url).searchParams;
    const expected = readCookie(req, STATE);
    const clearState = cookie(STATE, '', { maxAge: 0 });
    if (q.get('error')) return redirect('/signup?error=cancelled', [clearState]);
    if (!q.get('code') || !expected || q.get('state') !== expected) return redirect('/signup?error=state', [clearState]);

    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: env('DISCORD_CLIENT_ID'),
        client_secret: env('DISCORD_CLIENT_SECRET'),
        grant_type: 'authorization_code',
        code: q.get('code'),
        redirect_uri: callbackUrl(req),
      }),
    });
    if (!tokenRes.ok) { console.error('discord token', tokenRes.status, await tokenRes.text()); return redirect('/signup?error=discord', [clearState]); }
    const { access_token } = await tokenRes.json();

    const meRes = await fetch('https://discord.com/api/users/@me', { headers: { authorization: `Bearer ${access_token}` } });
    if (!meRes.ok) return redirect('/signup?error=discord', [clearState]);
    const d = await meRes.json();
    // The access token is not stored: StaffCard only needs the identity.

    const s = store();
    const key = `users/${d.id}`;
    const existing = await s.get(key, { type: 'json' });
    const now = new Date().toISOString();
    const user = {
      ...(existing || { discordId: d.id, handle: null, status: 'draft', createdAt: now }),
      discordUsername: d.username,
      globalName: d.global_name || null,
      discordAvatar: d.avatar || null,
      lastLoginAt: now,
    };
    await s.setJSON(key, user);
    if (!existing) {
      await s.setJSON(`content/${d.id}`, emptyContent(d.global_name || d.username), { onlyIfNew: true });
      await s.setJSON(`appearance/${d.id}`, { layoutVersion: 1 }, { onlyIfNew: true });
    }
    // First time (or setup never finished): onboarding builds the first draft.
    let next = null;
    try { next = safeNext(decodeURIComponent(readCookie(req, NEXT) || '')); } catch {}
    return redirect(next || (user.handle ? '/edit/' : '/welcome/'), [clearState, cookie(NEXT, '', { maxAge: 0 }), sessionCookie(d.id)]);
  }

  return new Response('Not found', { status: 404 });
};
