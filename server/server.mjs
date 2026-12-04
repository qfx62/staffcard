// Server-only helpers shared by the functions: config, sessions, storage, responses.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { cleanAppearance, emptyContent, handleKey, profileUrl } from '../public/js/shared.mjs';

/* ---------------- config ---------------- */

// The platform adapter (functions/_lib.js on Cloudflare) sets the request's env bindings here.
export const env = (k, d = '') =>
  globalThis.__staffcardEnv?.[k] ?? (typeof process !== 'undefined' ? process.env?.[k] : undefined) ?? d;

export function siteConfig(req) {
  const origin = (env('PUBLIC_ORIGIN') || new URL(req.url).origin).replace(/\/$/, '');
  return {
    origin,
    mode: env('PROFILE_URL_MODE', 'path') === 'subdomain' ? 'subdomain' : 'path',
    baseDomain: env('STAFFCARD_BASE_DOMAIN'),
  };
}
export const urlFor = (handle, req) => profileUrl(handle, siteConfig(req));

/* ---------------- responses ---------------- */

/** Headers every server-made response carries: no framing by other sites, no MIME sniffing. */
export const SECURITY_HEADERS = {
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
};

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS, ...headers } });
export const fail = (status, error, extra = {}) => json({ error, ...extra }, status);
export const redirect = (location, cookies = []) => {
  const h = new Headers({ location, 'cache-control': 'no-store' });
  cookies.forEach((c) => h.append('set-cookie', c));
  return new Response(null, { status: 302, headers: h });
};

/**
 * True for https://<handle>.<CANONICAL_HOST>, the card pages (name.staffcard.me). Every subdomain is served
 * by our own worker with our own card page, so they count as our pages for likes, vouches and reports.
 */
export function isCardOrigin(origin, canonicalHost = env('CANONICAL_HOST')) {
  if (!origin || !canonicalHost) return false;
  const m = /^https:\/\/([a-z0-9-]{3,32})\.(.+)$/.exec(origin);
  return !!m && m[2] === canonicalHost && m[1] !== 'www';
}

/** Blocks cross-site writes: mutating requests must come from our own pages. */
export function sameOrigin(req) {
  const o = req.headers.get('origin');
  if (!o) return req.headers.get('sec-fetch-site') === 'same-origin';
  return o === new URL(req.url).origin || isCardOrigin(o);
}

/* ---------------- cookies & sessions ---------------- */

export function cookie(name, value, { maxAge, httpOnly = true } = {}) {
  // No Domain attribute on purpose: host-only cookies never reach *.staffcard profile subdomains.
  return [`${name}=${value}`, 'Path=/', 'Secure', 'SameSite=Lax', httpOnly && 'HttpOnly', maxAge != null && `Max-Age=${maxAge}`].filter(Boolean).join('; ');
}
export function readCookie(req, name) {
  const m = (req.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? m[1] : null;
}

const SESSION = 'sc_session';
const SESSION_DAYS = 30;
const b64 = (s) => Buffer.from(s).toString('base64url');
function secret() {
  const s = env('SESSION_SECRET');
  if (!s || s.length < 32) throw new Error('SESSION_SECRET is missing or shorter than 32 characters');
  return s;
}
const sign = (data) => createHmac('sha256', secret()).update(data).digest('base64url');

export function sessionCookie(discordId) {
  const payload = b64(JSON.stringify({ sub: discordId, exp: Date.now() + SESSION_DAYS * 864e5 }));
  return cookie(SESSION, `${payload}.${sign(payload)}`, { maxAge: SESSION_DAYS * 86400 });
}
export const clearSessionCookie = () => cookie(SESSION, '', { maxAge: 0 });

/** Returns the signed-in Discord ID, or null. */
export function sessionUser(req) {
  const raw = readCookie(req, SESSION);
  if (!raw || !raw.includes('.')) return null;
  const [payload, sig] = raw.split('.');
  let expected;
  try { expected = sign(payload); } catch { return null; }
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const { sub, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return typeof sub === 'string' && exp > Date.now() ? sub : null;
  } catch { return null; }
}

export const randomToken = (n = 24) => randomBytes(n).toString('base64url');

/* ---------------- storage ----------------
 * users/{id}        account: discord identity, handle, publish status
 * handles/{key}     handle ownership (created with onlyIfNew, so claims can't collide)
 * content/{id}      profile_content: what the member edits
 * appearance/{id}   profile_appearance: layout + future theme settings
 * verification/{id} StaffCard records: role verification states (members can't write these)
 * vouches/{id}      StaffCard records: approved vouches (members can't write these)
 * avatars/{id}      uploaded avatar bytes
 */
export const store = () => {
  const s = globalThis.__staffcardTestStore ?? globalThis.__staffcardStore;
  if (!s) throw new Error('No storage configured (is the D1 binding "DB" set?)');
  return s;
};

export async function loadAccount(id) {
  const s = store();
  const [user, content, appearance, verification, vouches] = await Promise.all([
    s.get(`users/${id}`, { type: 'json' }),
    s.get(`content/${id}`, { type: 'json' }),
    s.get(`appearance/${id}`, { type: 'json' }),
    s.get(`verification/${id}`, { type: 'json' }),
    s.get(`vouches/${id}`, { type: 'json' }),
  ]);
  if (!user) return null;
  return {
    user,
    content: content || emptyContent(user.globalName || user.discordUsername),
    appearance: cleanAppearance(appearance || {}),
    verification: verification || { roles: {} },
    vouches: vouches || { approved: [] },
  };
}

export async function ownerOfHandle(handle) {
  const rec = await store().get(`handles/${handleKey(handle)}`, { type: 'json' });
  return rec?.discordId || null;
}

export function avatarUrl(user, content, origin = '') {
  if (content?.avatar === 'custom' && content.avatarVersion) return `${origin}/api/avatar/${user.discordId}?v=${content.avatarVersion}`;
  if (user.discordAvatar) {
    const ext = user.discordAvatar.startsWith('a_') ? 'gif' : 'png';
    return `https://cdn.discordapp.com/avatars/${user.discordId}/${user.discordAvatar}.${ext}?size=256`;
  }
  return `${origin}${DEFAULT_AVATAR}`;
}
/** Shown when someone has no profile picture, or theirs can't be loaded. */
export const DEFAULT_AVATAR = '/img/default-avatar.png';

/** The account as the dashboard sees it (never includes other members' data). */
export function accountView(acc, req) {
  const { origin } = siteConfig(req);
  return {
    user: {
      discordId: acc.user.discordId,
      discordUsername: acc.user.discordUsername,
      handle: acc.user.handle,
      globalName: acc.user.globalName || null,
      intent: acc.user.intent || null,
      onboarded: !!acc.user.onboardedAt,
      status: acc.user.status,
      publishedAt: acc.user.publishedAt || null,
      url: acc.user.handle ? urlFor(acc.user.handle, req) : null,
      avatarUrl: avatarUrl(acc.user, acc.content, origin),
      coverUrl: acc.appearance?.cover?.kind === 'image' && acc.appearance.cover.v ? `/api/cover/${acc.user.discordId}?v=${acc.appearance.cover.v}` : null,
      discordAvatarUrl: avatarUrl(acc.user, { avatar: 'discord' }, origin),
    },
    content: acc.content,
    appearance: acc.appearance,
    verification: acc.verification,
    vouches: acc.vouches,
    config: siteConfig(req),
  };
}
