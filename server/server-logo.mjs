// Server logos on staff history roles.
//   POST /api/server-logo        upload (the editor sends a 256x256 WebP/PNG it already resized) -> { logo, url }
//   GET  /api/server-logo/:logo  serve a logo
// The role keeps the returned logo ID; roles without one show the StaffCard logo.
import { fail, json, randomToken, sameOrigin, sessionUser, store } from './server.mjs';

const MAX = 300_000;
const PER_DAY = 40;
export const LOGO_ID = /^l[a-z0-9]{10,30}$/;

function sniff(buf) {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

/**
 * On profile save: keep only logos this member uploaded, and delete logos that no role uses anymore.
 * Mutates content.roles[].logo.
 */
export async function settleLogos(ownerId, oldContent, content) {
  const s = store();
  const before = new Set((oldContent?.roles || []).map((r) => r.logo).filter(Boolean));
  for (const r of content.roles) {
    if (!r.logo || before.has(r.logo)) continue;
    const got = await s.getWithMetadata(`logos/${r.logo}`, { type: 'arrayBuffer' });
    if (got?.metadata?.owner !== ownerId) r.logo = null;
  }
  const now = new Set(content.roles.map((r) => r.logo).filter(Boolean));
  for (const old of before) if (!now.has(old)) await s.delete(`logos/${old}`);
}

export default async (req, context) => {
  const s = store();

  if (req.method === 'GET') {
    const logo = context.params.logo;
    if (!LOGO_ID.test(logo || '')) return new Response('Not found', { status: 404 });
    const got = await s.getWithMetadata(`logos/${logo}`, { type: 'arrayBuffer' });
    if (!got) return new Response('Not found', { status: 404 });
    return new Response(got.data, {
      headers: {
        'content-type': got.metadata?.type || 'image/webp',
        'cache-control': 'public, max-age=31536000, immutable', // a new upload always gets a new ID
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'",
      },
    });
  }

  if (req.method === 'POST') {
    if (!sameOrigin(req)) return fail(403, 'Cross-site request blocked.');
    const id = sessionUser(req);
    if (!id) return fail(401, 'Sign in first.');
    if (+(req.headers.get('content-length') || 0) > MAX) return fail(413, 'That image is too large.');
    const buf = await req.arrayBuffer();
    if (buf.byteLength > MAX) return fail(413, 'That image is too large.');
    const type = sniff(buf);
    if (!type) return fail(415, 'Use a PNG, JPG or WebP image.');
    const day = new Date().toISOString().slice(0, 10);
    const rate = (await s.get(`logorate/${id}`, { type: 'json' })) || {};
    const count = rate.day === day ? rate.count : 0;
    if (count >= PER_DAY) return fail(429, 'That is a lot of logos for one day. Try again tomorrow.');
    const logo = `l${Date.now().toString(36)}${randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, '')}`.slice(0, 30);
    await s.set(`logos/${logo}`, buf, { metadata: { type, owner: id } });
    await s.setJSON(`logorate/${id}`, { day, count: count + 1 });
    return json({ logo, url: `/api/server-logo/${logo}` });
  }

  return fail(405, 'Method not allowed.');
};
