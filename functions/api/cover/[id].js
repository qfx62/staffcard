import { run } from '../../../server/cloudflare.mjs';
import handler from '../../../server/cover.mjs';

export const onRequest = run(handler);
