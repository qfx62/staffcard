// Avatars.
//   POST /api/avatar        upload (the editor sends a 256x256 WebP or PNG it already resized)
//   GET  /api/avatar/:id    serve an uploaded avatar
import { fail, json, loadAccount, sameOrigin, sessionUser, store } from '../lib/server.mjs';

const MAX = 400_000;
function sniff(buf) {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

export default async (req, context) => {
  const s = store();

  if (req.method === 'GET') {
    const id = context.params.id;
    if (!/^\d{5,25}$/.test(id || '')) return new Response('Not found', { status: 404 });
    const got = await s.getWithMetadata(`avatars/${id}`, { type: 'arrayBuffer' });
    if (!got) return new Response('Not found', { status: 404 });
    return new Response(got.data, {
      headers: {
        'content-type': got.metadata?.type || 'image/webp',
        'cache-control': 'public, max-age=31536000, immutable', // URLs carry ?v=<version>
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
    const acc = await loadAccount(id);
    if (!acc) return fail(401, 'Sign in first.');
    await s.set(`avatars/${id}`, buf, { metadata: { type } });
    const content = { ...acc.content, avatar: 'custom', avatarVersion: (acc.content.avatarVersion || 0) + 1 };
    await s.setJSON(`content/${id}`, content);
    return json({ avatarUrl: `/api/avatar/${id}?v=${content.avatarVersion}`, avatarVersion: content.avatarVersion });
  }

  return fail(405, 'Method not allowed.');
};

export const config = { path: ['/api/avatar', '/api/avatar/:id'] };
