import { run } from '../../../server/cloudflare.mjs';
import handler from '../../../server/admin.mjs';

export const onRequest = run(handler);
