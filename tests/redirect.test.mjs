// The old-address redirect: only page visits on staffcard.pages.dev, only when CANONICAL_HOST is set.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalRedirect } from '../functions/_middleware.js';

const r = (url, method = 'GET') => new Request(url, { method });

test('pages on the old address go to staffcard.me with the same path', () => {
  const res = canonicalRedirect(r('https://staffcard.pages.dev/u/nova?x=1'), 'staffcard.me');
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), 'https://staffcard.me/u/nova?x=1');
});

test('nothing happens until CANONICAL_HOST is set, on the new host, for the API, writes and previews', () => {
  assert.equal(canonicalRedirect(r('https://staffcard.pages.dev/'), ''), null);
  assert.equal(canonicalRedirect(r('https://staffcard.me/u/nova'), 'staffcard.me'), null);
  assert.equal(canonicalRedirect(r('https://staffcard.pages.dev/api/bot/card'), 'staffcard.me'), null);
  assert.equal(canonicalRedirect(r('https://staffcard.pages.dev/u/nova', 'POST'), 'staffcard.me'), null);
  assert.equal(canonicalRedirect(r('https://abc123.staffcard.pages.dev/'), 'staffcard.me'), null);
});
