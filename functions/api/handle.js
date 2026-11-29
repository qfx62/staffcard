import { run } from '../../server/cloudflare.mjs';
import handler from '../../server/account.mjs';

export const onRequest = run(handler);
