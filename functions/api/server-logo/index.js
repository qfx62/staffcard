import { run } from '../../../server/cloudflare.mjs';
import handler from '../../../server/server-logo.mjs';

export const onRequest = run(handler);
