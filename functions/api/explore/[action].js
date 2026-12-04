import { run } from '../../../server/cloudflare.mjs';
import handler from '../../../server/explore.mjs';

export const onRequest = run(handler);
