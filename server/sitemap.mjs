// GET /sitemap.xml: public pages plus every published card (drafts are never listed).
import { esc } from '../public/js/shared.mjs';
import { SECURITY_HEADERS, siteConfig, store, urlFor } from './server.mjs';

const STATIC = ['/', '/explore/', '/about/', '/verification/', '/privacy/', '/terms/', '/signup/'];

export default async (req) => {
  const { origin } = siteConfig(req);
  const users = await store().list('users/', { limit: 5000 });
  const cards = users
    .map((u) => u.value)
    .filter((u) => u?.status === 'published' && u.handle)
    .map((u) => ({ loc: urlFor(u.handle, req), lastmod: (u.updatedAt || u.publishedAt || '').slice(0, 10) }));
  const urls = [...STATIC.map((p) => ({ loc: origin + p })), ...cards]
    .map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`).join('\n');
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`, {
    headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600', ...SECURITY_HEADERS },
  });
};
