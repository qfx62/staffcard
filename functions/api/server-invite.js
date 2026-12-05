import { run } from '../../server/cloudflare.mjs';
import handler from '../../server/role-invites.mjs';

export const onRequest = run(handler);
