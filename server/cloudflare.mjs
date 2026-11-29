// Cloudflare Pages adapter: wires the request's env (secrets + the D1 binding "DB")
// into the platform-neutral handlers in this folder.
import { d1Store } from './d1-store.mjs';

export const run = (handler) => async (ctx) => {
  globalThis.__staffcardEnv = ctx.env;
  globalThis.__staffcardStore = ctx.env?.DB ? d1Store(ctx.env.DB) : undefined;
  try {
    return await handler(ctx.request, { params: ctx.params || {} });
  } catch (err) {
    console.error(err);
    return new Response(JSON.stringify({ error: 'Something went wrong on our side. Please try again.' }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
};
