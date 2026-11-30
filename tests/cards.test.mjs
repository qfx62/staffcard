// Public card + "View all" pop-ups: counts, voucher details, escaping.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyContent, fmtDuration, renderBadge, renderDetails, roleMonths } from '../public/js/shared.mjs';

const content = {
  ...emptyContent('Nova'),
  roles: [
    { id: 'a', server: 'Alpha <b>', role: 'Mod', start: '2024-01', end: '', members: 1200, summary: 'Ran reports' },
    { id: 'b', server: 'Beta', role: 'Admin', start: '2022-01', end: '2022-12', members: null, summary: '' },
    { id: 'c', server: 'Gamma', role: 'Helper', start: '2021-03', end: '2021-08', members: null, summary: '' },
    { id: 'd', server: 'Delta', role: 'Trial', start: '2020-03', end: '2020-05', members: null, summary: '' },
  ],
};
const vouches = {
  approved: [
    { author: 'Kai', authorHandle: 'kai', avatar: 'https://cdn.discordapp.com/embed/avatars/1.png', rating: 5, text: 'Great <script>alert(1)</script>', date: '2026-02-01T00:00:00Z' },
    { author: 'Mo', username: 'mo_', avatar: null, rating: 3, text: 'Okay work here', date: '2026-01-01T00:00:00Z' },
    { author: 'Ex', rating: 4, text: 'From the old site', date: '2024-01-01T00:00:00Z', imported: true },
    { author: 'Zed', rating: 5, text: 'Another one', date: '2025-06-01T00:00:00Z' },
  ],
};
const opts = { profile: { handle: 'nova', avatarUrl: '/x.png', content, url: 'https://staffcard.pages.dev/u/nova' }, verification: { roles: { a: 'verified', b: 'in_review' } }, vouches };

test('card shows three of each with View all buttons, voucher pictures and @handles', () => {
  const html = renderBadge({ ...opts, interactive: true });
  assert.equal((html.match(/class="bc-vouch/g) || []).length, 3);
  assert.equal((html.match(/bc-role-item/g) || []).length, 3);
  assert.match(html, /data-open="vouchesDlg">View all 4 vouches/);
  assert.match(html, /data-open="rolesDlg">View all 4 servers/);
  assert.match(html, /<img class="bc-vav" src="https:\/\/cdn\.discordapp\.com\/embed\/avatars\/1\.png"/);
  assert.match(html, /href="\/u\/kai"/);
  assert.match(html, /<img class="bc-vav" src="\/img\/default-avatar\.png"/, 'no picture: the default one');
  assert.match(html, /@mo_/);
  assert.ok(!html.includes('<script>') && !html.includes('Alpha <b>'), 'user text is escaped');
  assert.ok(!html.includes('undefined'));
});

test('editor preview has no pop-up buttons', () => {
  const html = renderBadge({ ...opts, interactive: false });
  assert.ok(!html.includes('data-open'));
  assert.ok(!html.includes('href="/u/kai"'), 'no links inside the preview');
});

test('pop-ups list everything with a rating breakdown and filters', () => {
  const html = renderDetails(opts);
  assert.equal((html.match(/class="bc-vouch/g) || []).length, 4);
  assert.equal((html.match(/bc-role-item/g) || []).length, 4);
  assert.match(html, /<b>4\.3<\/b>/); // imported vouches don't count: (5 + 3 + 5) / 3
  assert.match(html, /data-filter="imported"/);
  assert.match(html, /data-filter="verified"/);
  assert.ok(!html.includes('<script>') && !html.includes('undefined'));
  assert.equal(renderDetails({ ...opts, profile: { ...opts.profile, content: emptyContent('X') }, vouches: {} }), '');
});

test('durations', () => {
  assert.equal(roleMonths('2022-01', '2022-12'), 12);
  assert.equal(fmtDuration(12), '1 yr');
  assert.equal(fmtDuration(14), '1 yr 2 mos');
  assert.equal(fmtDuration(30, { short: true }), '2.5 yrs');
  assert.equal(roleMonths('', ''), 0);
});

test('roles keep only well-formed logo IDs; cards fall back to the StaffCard logo', async () => {
  const { cleanContent } = await import('../public/js/shared.mjs');
  const base = { displayName: 'N', roles: [{ server: 'A', role: 'B', start: '2024-01', logo: 'lmx28ecx6sinzxug' }, { server: 'C', role: 'D', start: '2024-01', logo: '../../etc' }] };
  const { content } = cleanContent(base);
  assert.equal(content.roles[0].logo, 'lmx28ecx6sinzxug');
  assert.equal(content.roles[1].logo, null);
  const html = renderBadge({ ...opts, profile: { ...opts.profile, content: { ...content, roles: content.roles } }, interactive: true });
  assert.match(html, /src="\/api\/server-logo\/lmx28ecx6sinzxug"/);
  assert.match(html, /bc-mono is-default[^>]*><img class="bc-logo" src="\/logo\.png"/);
});

test('avatar decorations: only known ones, drawn over the avatar', async () => {
  const { cleanAppearance, DECORATIONS } = await import('../public/js/shared.mjs');
  assert.equal(Object.keys(DECORATIONS).length, 10);
  assert.equal(cleanAppearance({ decoration: 'night-orbit' }).decoration, 'night-orbit');
  assert.equal(cleanAppearance({ decoration: '../../etc' }).decoration, '');
  assert.equal(cleanAppearance({}).decoration, '', 'old cards keep no decoration');
  const html = renderBadge({ ...opts, appearance: { decoration: 'frostbite' }, interactive: true });
  assert.match(html, /bc-ring has-deco[^]*?<img class="bc-deco" src="\/img\/frames\/frostbite\.webp"/);
});
