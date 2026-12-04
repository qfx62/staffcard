import { run } from '../../server/cloudflare.mjs';
import handler from '../../server/report.mjs';

export const onRequest = run(handler);
