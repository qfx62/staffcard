// Reporting a card. Only admins see reports (dashboard → Reports).
//   GET  /api/report?handle=x                 { signedIn, self, already }
//   POST /api/report {handle, reason, text}   file a report
// Storage:
//   reports/{id}                       { id, targetId, targetHandle, targetName, reporterId, reporterName, reason, text, status, createdAt, ... }
//   reportedby/{targetId}:{reporterId}  one open report per person per card (removed when it's handled)
//   reportrate/{reporterId}            daily limit
import { emit } from './events.mjs';
import { findTarget } from './vouch.mjs';
import { fail, json, loadAccount, randomToken, sameOrigin, sessionUser, store } from './server.mjs';

export const REPORT_REASONS = {
  fake_roles: 'Fake or exaggerated staff roles',
  fake_vouches: 'Fake or bought vouches',
  impersonation: 'Pretending to be someone else',
  inappropriate: 'Inappropriate name, picture or text',
  scam: 'Scam or harmful links',
  other: 'Something else',
};
const PER_DAY = 10;

async function readJson(req) {
  if (+(req.headers.get('content-length') || 0) > 4_000) return null;
  try { return await req.json(); } catch { return null; }
}

export default async (req) => {
  const me = sessionUser(req);
  const s = store();

  if (req.method === 'GET') {
    const t = await findTarget({ handle: new URL(req.url).searchParams.get('handle') });
    if (!t) return fail(404, 'Card not found.');
    if (!me) return json({ signedIn: false });
    return json({ signedIn: true, self: me === t.id, already: !!(await s.get(`reportedby/${t.id}:${me}`, { type: 'json' })) });
  }

  if (req.method !== 'POST') return fail(405, 'Method not allowed.');
  if (!sameOrigin(req)) return fail(403, 'Cross-site request blocked.');
  if (!me) return fail(401, 'Sign in with Discord to report a card.');
  const reporter = await loadAccount(me);
  if (!reporter) return fail(401, 'Sign in with Discord to report a card.');
  const body = await readJson(req);
  if (!body) return fail(400, 'Nothing to send.');
  const t = await findTarget({ handle: body.handle });
  if (!t) return fail(404, 'Card not found.');
  if (t.id === me) return fail(403, "You can't report your own card.");
  if (!Object.hasOwn(REPORT_REASONS, body.reason)) return fail(422, 'Pick a reason.');
  const text = String(body.text || '').replace(/\r\n/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, 1000);
  if (text.length < 10) return fail(422, 'Tell us a bit more (at least 10 characters).');

  const day = new Date().toISOString().slice(0, 10);
  const rate = (await s.get(`reportrate/${me}`, { type: 'json' })) || {};
  const used = rate.day === day ? rate.count : 0;
  if (used >= PER_DAY) return fail(429, 'You have sent a lot of reports today. Try again tomorrow.');

  const claim = await s.setJSON(`reportedby/${t.id}:${me}`, { at: new Date().toISOString() }, { onlyIfNew: true });
  if (!claim?.modified) return fail(409, "You've already reported this card. Our team is looking at it.");

  const id = `r${Date.now().toString(36)}${randomToken(4).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  await s.setJSON(`reports/${id}`, {
    id, targetId: t.id, targetHandle: t.h, targetName: t.acc.content.displayName,
    reporterId: me, reporterName: reporter.content.displayName || reporter.user.discordUsername,
    reporterHandle: reporter.user.status === 'published' ? reporter.user.handle : null, reporterUsername: reporter.user.discordUsername,
    reason: body.reason, text, status: 'open', createdAt: new Date().toISOString(),
  });
  await s.setJSON(`reportrate/${me}`, { day, count: used + 1 });
  await emit('report_submitted', { reportId: id, targetId: t.id, targetHandle: t.h, reason: body.reason });
  return json({ ok: true, message: "Thanks. Our team will look at it. You'll get a notification when it's handled." });
};
