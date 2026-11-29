import { run } from '../../../server/cloudflare.mjs';
import handler from '../../../server/auth.mjs';

export const onRequest = run(handler);
