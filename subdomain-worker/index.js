// Card pages on their own subdomain: nova.staffcard.me shows the card at staffcard.me/u/nova.
//
// Runs as a Cloudflare Worker on the route *.staffcard.me/* (needs a proxied wildcard DNS record "*").
//   nova.staffcard.me/            → the card, fetched from the main site with the x-staffcard-card header
//   nova.staffcard.me/robots.txt  → allow crawling, point at the main sitemap
//   nova.staffcard.me/anything    → staffcard.me/anything (the card page loads its files from there anyway)
//   www.staffcard.me/...          → staffcard.me/...
//   admin.staffcard.me/           → the team dashboard (staffcard.me/admin/), with <base> pointing at the main site
// The main site keeps the login cookie to itself; card pages call its API (see functions/_middleware.js).
const HANDLE = /^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])$/;

export function route(request, apex) {
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase();
  const label = host.endsWith(`.${apex}`) ? host.slice(0, -(apex.length + 1)) : '';
  if (!label || label === 'www' || !HANDLE.test(label)) return { redirect: `https://${apex}${url.pathname}${url.search}` };
  if (label === 'admin') {
    if (url.pathname === '/' || url.pathname === '/index.html') return { admin: true };
    if (url.pathname === '/robots.txt') return { robots: 'none' };
    return { redirect: `https://${apex}${url.pathname}${url.search}` };
  }
  if (url.pathname === '/robots.txt') return { robots: true };
  if (url.pathname !== '/') return { redirect: `https://${apex}${url.pathname}${url.search}` };
  return { card: label };
}

// The dashboard page from the main site. Its scripts, styles and API calls must go to the main site (the only place
// with the files and the login cookie), so a <base> tag is added and the page's CSP allows it.
async function adminPage(apex) {
  const res = await fetch(`https://${apex}/admin/`, { headers: { 'x-staffcard-admin': '1', accept: 'text/html' }, redirect: 'manual' });
  if (!res.ok) return new Response('The dashboard is not available right now.', { status: 502 });
  const out = new HTMLRewriter()
    .on('head', { element(el) { el.prepend(`<base href="https://${apex}/">`, { html: true }); } })
    .transform(new Response(res.body, res));
  out.headers.set('content-security-policy', `frame-ancestors 'none'; base-uri https://${apex}; object-src 'none'`);
  out.headers.set('cache-control', 'no-store');
  out.headers.set('x-robots-tag', 'noindex, nofollow');
  out.headers.delete('set-cookie');
  return out;
}

export default {
  async fetch(request, env) {
    const apex = env.APEX || 'staffcard.me';
    const r = route(request, apex);
    if (r.redirect) return Response.redirect(r.redirect, 301);
    if (r.robots) {
      const body = r.robots === 'none' ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nAllow: /\n\nSitemap: https://${apex}/sitemap.xml\n`;
      return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (r.admin) return adminPage(apex);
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
