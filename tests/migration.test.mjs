// RYCP -> StaffCard conversion, on made-up data that covers the awkward cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapAvailability, normalizeDate, transform } from '../migration/transform.mjs';
import { cleanContent, handleProblem } from '../public/js/shared.mjs';
import { roleSig } from '../server/review.mjs';

const ME = '100000000000000001', ANA = '100000000000000002', BOB = '100000000000000003', GONE = '100000000000000004', ADMIN = '100000000000000005';
const exp = { tables: {
  profiles: [
    { discord_id: ME, username: 'qfxdev', display_name: 'qfx', avatar_url: `https://cdn.discordapp.com/avatars/${ME}/abc123.png`, custom_slug: 'qfx', account_status: 'active', skills: '[]', links: '[]' },
    { discord_id: ANA, username: 'Ana_Mod', display_name: 'Ana', avatar_url: `https://cdn.discordapp.com/avatars/${ANA}/a_def456.gif?size=128`,
      headline: 'Head moderator', bio: 'I moderate.', availability: 'Available for work', skills: '["Moderation",{"name":"Events"}]',
      links: '[{"label":"Site","url":"https://ana.example.com"},"javascript:alert(1)"]', custom_slug: 'Ana', account_status: 'active', portfolio_type: 'staff', updated_at: '2026-09-01 10:00:00' },
    { discord_id: BOB, username: 'admin', display_name: 'Bob', avatar_url: 'https://rycp.pro/api/files/x.png', custom_slug: '', account_status: 'active', skills: 'not json', links: null },
    { discord_id: GONE, username: 'gone', display_name: 'Gone', custom_slug: 'gone', account_status: 'deleted' },
    { discord_id: ADMIN, username: 'srv', display_name: 'A Server', portfolio_type: 'server', account_status: 'active' },
  ],
  experiences: [
    { id: 1, user_id: ANA, server_name: 'Emberfall SMP', role_name: 'Admin', start_date: '2026-05', end_date: 'Present', responsibilities: 'Ran appeals', verification_status: 'verified' },
    { id: 2, user_id: ANA, server_name: 'Kraken', role_name: 'Mod', start_date: '14/02/2025', end_date: '05/2026', verification_status: 'self_reported' },
    { id: 5, user_id: BOB, server_name: 'Pixel', role_name: 'Helper', start_date: '2026-01', verification_status: 'management_verified' },
    { id: 3, user_id: ANA, server_name: 'Shady', role_name: 'Owner', start_date: '', end_date: '', verification_status: 'rejected', created_at: '2026-03-02 00:00:00' },
    { id: 4, user_id: GONE, server_name: 'X', role_name: 'Y', start_date: '2026-01', verification_status: 'verified' },
  ],
  reviews: [
    { id: 10, target_id: ANA, reviewer_id: BOB, reviewer_name: 'Bob', stars: 5, message: 'Great mod, fast and fair.', status: 'approved', created_at: '2026-09-02 12:00:00' },
    { id: 11, target_id: ANA, reviewer_id: '999', reviewer_name: 'Stranger', stars: 4, message: 'Pending one', status: 'pending', created_at: '2026-09-03 12:00:00' },
    { id: 12, target_id: ANA, reviewer_id: ANA, reviewer_name: 'Ana', stars: 5, message: 'self vouch', status: 'approved' },
    { id: 13, target_id: ANA, reviewer_id: '998', reviewer_name: 'Denied', stars: 1, message: 'nope', status: 'denied' },
    { id: 14, target_id: ME, reviewer_id: ANA, reviewer_name: 'Ana', stars: 5, message: 'qfx built our bot', status: 'approved', created_at: '2026-09-04 12:00:00' },
  ],
  vouches: [
    { id: 20, recipient_id: ANA, reviewer_id: BOB, stars: 4, message: 'old vouch', status: 'approved', created_at: '2025-01-01 00:00:00' },
    { id: 21, recipient_id: ANA, reviewer_id: BOB, stars: 4, message: 'never approved', status: 'pending' },
  ],
} };

const run = () => transform(exp, { users: new Set([ME]), handles: new Set(['qfxdev']) }, '2026-11-29T00:00:00.000Z');
const rec = (out, key) => out.records.find((r) => r.key === key)?.value;

test('dates and availability normalise', () => {
  assert.equal(normalizeDate('2026-05'), '2026-05');
  assert.equal(normalizeDate('14/02/2025'), '2025-02-14');
  assert.equal(normalizeDate('05/2026'), '2026-05');
  assert.equal(normalizeDate('2026-02-31'), '2026-02', 'impossible day falls back to the month');
  assert.equal(normalizeDate('garbage'), '');
  assert.equal(mapAvailability('Available for work'), 'open');
  assert.equal(mapAvailability('Not available'), 'unavailable');
  assert.equal(mapAvailability('Busy right now'), 'busy');
  assert.equal(mapAvailability('Paid commissions only'), 'paid');
});

test('profiles: active ones migrate, existing StaffCard accounts are untouched', () => {
  const out = run();
  assert.equal(out.report.profiles, 2, 'Ana and Bob');
  assert.equal(out.report.skippedExisting, 1, 'qfx already on StaffCard');
  assert.equal(out.report.skippedInactive, 1);
  assert.equal(rec(out, `users/${ME}`), undefined, 'existing account never rewritten');
  assert.equal(rec(out, `users/${GONE}`), undefined);
  assert.equal(rec(out, `users/${ADMIN}`), undefined, 'server listings skipped');

  const ana = rec(out, `users/${ANA}`);
  assert.equal(ana.handle, 'ana');
  assert.equal(ana.status, 'published');
  assert.equal(ana.discordAvatar, 'a_def456');
  assert.equal(ana.migratedFrom.slug, 'Ana');
  const bob = rec(out, `users/${BOB}`);
  assert.ok(!handleProblem(bob.handle) && bob.handle !== 'admin', `reserved username gets a safe handle (${bob.handle})`);
  assert.equal(bob.discordAvatar, null, 'non-Discord avatar falls back to the Discord default');

  const c = rec(out, `content/${ANA}`);
  assert.deepEqual(c.specialties, ['Moderation', 'Events']);
  assert.equal(c.links.length, 1, 'unsafe link dropped');
  assert.equal(c.availability, 'open');
  assert.deepEqual(cleanContent(c).errors, [], 'migrated content is valid StaffCard content');
});

test('roles keep their verification, others go to review', () => {
  const out = run();
  const c = rec(out, `content/${ANA}`), v = rec(out, `verification/${ANA}`);
  assert.equal(c.roles.length, 3);
  const [admin, kraken, shady] = c.roles;
  assert.equal(v.roles[admin.id], 'verified');
  assert.equal(v.sigs[admin.id], roleSig(admin), 'signature matches, so a later save keeps the badge');
  assert.equal(kraken.start, '2025-02-14'); assert.equal(kraken.end, '2026-05');
  assert.equal(v.roles[kraken.id], 'in_review');
  assert.ok(rec(out, `queue/role/${ANA}:${kraken.id}`), 'self-reported role queued for staff');
  assert.equal(v.roles[shady.id], 'rejected');
  assert.equal(shady.start, '2026-03', 'missing start date falls back to when it was added');
  assert.equal(rec(out, `verification/${BOB}`).roles.rycpx0005, 'verified', "RYCP's 'management_verified' keeps the badge");
  assert.equal(out.report.rolesVerified, 2); assert.equal(out.report.rolesInReview, 1); assert.equal(out.report.rolesRejected, 1);
});

test('vouches: approved count, pending queued, legacy imported, junk skipped, existing accounts merged', () => {
  const out = run();
  const list = rec(out, `vouches/${ANA}`).approved;
  assert.deepEqual(list.map((v) => v.id), ['rycp-r10', 'rycp-v20'], 'approved first, then imported');
  assert.equal(list[0].authorHandle, rec(out, `users/${BOB}`).handle, 'author links to their migrated card');
  assert.equal(list[1].imported, true);
  assert.ok(rec(out, 'queue/vouch/vrycp11'), 'pending review waits for staff');
  assert.ok(rec(out, `vouchedby/${ANA}:${BOB}`), 'Bob cannot vouch for Ana twice');
  assert.equal(out.report.vouchesSkipped, 3, 'self vouch, denied review, unapproved legacy vouch');
  const mine = out.records.find((r) => r.key === `vouches/${ME}`);
  assert.equal(mine.mergeVouches, true, "qfx's existing StaffCard vouches get RYCP's merged in");
  assert.equal(mine.value.approved[0].text, 'qfx built our bot');
});

test('old links redirect to the new card', () => {
  const out = run();
  assert.ok(out.redirects.some((r) => r.from === '/Ana' && r.to === '/u/ana'));
  assert.ok(out.redirects.some((r) => r.from === `/${ANA}` && r.to === '/u/ana'), 'the /<discord id> form too');
  assert.ok(out.redirects.some((r) => r.from === `/${BOB}`), 'no slug: discord id URL');
});

test('existing accounts get a role merge; long histories keep verified + newest 15', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ id: 100 + i, user_id: ANA, server_name: `S${i}`, role_name: 'Mod',
    start_date: `2025-${String((i % 12) + 1).padStart(2, '0')}`, verification_status: i === 0 ? 'management_verified' : 'self_reported' }));
  const mine = { id: 200, user_id: ME, server_name: 'PvPHQ', role_name: 'Moderator', start_date: '2026-05', verification_status: 'management_verified' };
  const out = transform({ tables: { ...exp.tables, experiences: [...many, mine] } }, { users: new Set([ME]), handles: new Set() });
  const roles = out.records.find((r) => r.key === `content/${ANA}`).value.roles;
  assert.equal(roles.length, 15);
  assert.equal(roles[0].server, 'S0', 'the verified role is kept first');
  assert.ok(out.report.warnings.some((w) => w.includes('20 roles')));
  const merge = out.records.find((r) => r.key === `merge-roles/${ME}`);
  assert.equal(merge.mergeRoles[0].role.server, 'PvPHQ');
  assert.equal(merge.mergeRoles[0].state, 'verified');
  assert.equal(out.records.find((r) => r.key === `content/${ME}`), undefined, 'existing content is never replaced wholesale');
});

test('profiles-and-vouches-only mode brings over no roles at all', () => {
  const out = transform(exp, { users: new Set([ME]), handles: new Set() }, undefined, { includeRoles: false });
  assert.equal(out.records.find((r) => r.key === `content/${ANA}`).value.roles.length, 0);
  assert.deepEqual(out.records.find((r) => r.key === `verification/${ANA}`).value.roles, {});
  assert.ok(!out.records.some((r) => r.key.startsWith('queue/role/') || r.key.startsWith('merge-roles/')));
  assert.equal(out.report.roles, 0);
  assert.equal(out.records.find((r) => r.key === `vouches/${ANA}`).value.approved.length, 2, 'vouches still come over');
});
