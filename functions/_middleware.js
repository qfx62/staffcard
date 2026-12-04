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

export const onRequest = (context) => canonicalRedirect(context.request, context.env.CANONICAL_HOST) || context.next();
