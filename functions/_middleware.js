// Old address → new address. When CANONICAL_HOST is set on Cloudflare (e.g. "staffcard.me"), page visits to
// staffcard.pages.dev are sent there with a permanent redirect, keeping the path (/u/nova → staffcard.me/u/nova).
// The API is left alone, so bots and old sessions keep working until they're switched over.
// Preview deployments (<hash>.staffcard.pages.dev) are never redirected.
const OLD_HOST = 'staffcard.pages.dev';

export function canonicalRedirect(request, canonicalHost) {
  if (!canonicalHost) return null;
  const url = new URL(request.url);
  if (url.hostname !== OLD_HOST || url.hostname === canonicalHost) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (url.pathname.startsWith('/api/')) return null;
  return new Response(null, {
    status: 301,
    headers: { location: `https://${canonicalHost}${url.pathname}${url.search}`, 'cache-control': 'public, max-age=3600' },
  });
}

// The team dashboard lives on admin.staffcard.me (served by the subdomain worker, which asks for /admin/ with the
// x-staffcard-admin header). Visits to staffcard.me/admin/ are sent there; the #fragment survives the redirect.
export function adminRedirect(request, canonicalHost) {
  if (!canonicalHost) return null;
  const url = new URL(request.url);
  if (url.hostname !== canonicalHost || !/^\/admin(\/(index\.html)?)?$/.test(url.pathname)) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  if (request.headers.get('x-staffcard-admin') === '1') return null;
  return new Response(null, { status: 301, headers: { location: `https://admin.${canonicalHost}/`, 'cache-control': 'no-store' } });
}

// Card pages live on <handle>.staffcard.me (served by the subdomain worker) and call these APIs on
// staffcard.me. The login cookie stays host-only on staffcard.me; the browser sends it on these calls
// because the subdomain is the same site, and CORS lets the card page read the answer.
const CARD_APIS = new Set(['/api/like', '/api/vouch', '/api/report']);

export function cardOrigin(request, canonicalHost) {
  if (!canonicalHost) return null;
  const url = new URL(request.url);
  if (url.hostname !== canonicalHost) return null;
  const o = request.headers.get('origin') || '';
  // The dashboard on admin.staffcard.me may call the admin API (and only that).
  if (url.pathname.startsWith('/api/admin/')) return o === `https://admin.${canonicalHost}` ? o : null;
  if (!CARD_APIS.has(url.pathname)) return null;
  const m = /^https:\/\/([a-z0-9-]{3,32})\.(.+)$/.exec(o);
  return m && m[2] === canonicalHost && m[1] !== 'www' ? o : null;
}

const corsHeaders = (origin) => ({
  'access-control-allow-origin': origin,
  'access-control-allow-credentials': 'true',
  vary: 'Origin',
});

export async function withCardCors(context) {
  const { request, env } = context;
  const origin = cardOrigin(request, env.CANONICAL_HOST);
  if (!origin) return context.next();
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...corsHeaders(origin), 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '600' } });
  }
  const res = await context.next();
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(corsHeaders(origin))) out.headers.set(k, v);
  return out;
}

export const onRequest = (context) => canonicalRedirect(context.request, context.env.CANONICAL_HOST)
  || adminRedirect(context.request, context.env.CANONICAL_HOST) || withCardCors(context);
