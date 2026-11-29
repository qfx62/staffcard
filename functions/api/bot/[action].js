import { run } from '../../../server/cloudflare.mjs';
import handler from '../../../server/bot-api.mjs';

export const onRequest = run(handler);
