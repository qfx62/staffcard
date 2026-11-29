import { run } from '../../server/cloudflare.mjs';
import handler from '../../server/vouch.mjs';

export const onRequest = run(handler);
