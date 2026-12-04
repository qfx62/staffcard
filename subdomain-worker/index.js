// Card pages on their own subdomain: nova.staffcard.me shows the card at staffcard.me/u/nova.
//
// Runs as a Cloudflare Worker on the route *.staffcard.me/* (needs a proxied wildcard DNS record "*").
//   nova.staffcard.me/            → the card, fetched from the main site with the x-staffcard-card header
//   nova.staffcard.me/robots.txt  → allow crawling, point at the main sitemap
//   nova.staffcard.me/anything    → staffcard.me/anything (the card page loads its files from there anyway)
//   www.staffcard.me/...          → staffcard.me/...
// The main site keeps the login cookie to itself; card pages call its API (see functions/_middleware.js).
const HANDLE = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

export function route(request, apex) {
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase();
  const label = host.endsWith(`.${apex}`) ? host.slice(0, -(apex.length + 1)) : '';
  if (!label || label === 'www' || !HANDLE.test(label)) return { redirect: `https://${apex}${url.pathname}${url.search}` };
  if (url.pathname === '/robots.txt') return { robots: true };
  if (url.pathname !== '/') return { redirect: `https://${apex}${url.pathname}${url.search}` };
  return { card: label };
}

export default {
  async fetch(request, env) {
    const apex = env.APEX || 'staffcard.me';
    const r = route(request, apex);
    if (r.redirect) return Response.redirect(r.redirect, 301);
    if (r.robots) {
      return new Response(`User-agent: *\nAllow: /\n\nSitemap: https://${apex}/sitemap.xml\n`, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
    const res = await fetch(`https://${apex}/u/${r.card}`, {
      method: request.method,
      redirect: 'manual',
      headers: {
        'x-staffcard-card': r.card,
        accept: request.headers.get('accept') || 'text/html',
        'user-agent': request.headers.get('user-agent') || '',
      },
    });
    const out = new Response(res.body, res);
    out.headers.delete('set-cookie');
    return out;
  },
};
