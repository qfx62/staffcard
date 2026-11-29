import { run } from '../server/cloudflare.mjs';
import handler from '../server/sitemap.mjs';

export const onRequest = run(handler);
