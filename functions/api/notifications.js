import { run } from '../../server/cloudflare.mjs';
import handler from '../../server/notify.mjs';

export const onRequest = run(handler);
