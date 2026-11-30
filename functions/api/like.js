import { run } from '../../server/cloudflare.mjs';
import handler from '../../server/like.mjs';

export const onRequest = run(handler);
