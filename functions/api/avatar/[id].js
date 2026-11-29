import { run } from '../../../server/cloudflare.mjs';
import handler from '../../../server/avatar.mjs';

export const onRequest = run(handler);
