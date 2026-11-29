import { run } from '../../server/cloudflare.mjs';
import handler from '../../server/profile-page.mjs';

export const onRequest = run(handler);
