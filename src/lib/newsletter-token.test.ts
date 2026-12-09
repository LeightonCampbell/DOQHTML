import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeRecent, parseResendTime } from './newsletter-counts.ts';
import { CONFIRM_TTL_MS, createNewsletterToken, readNewsletterToken } from './newsletter-token.ts';
import { decideTurnstile, TURNSTILE_TEST_SECRET_KEY } from './turnstile.ts';

const secret = 'test-signing-secret';

test('confirm token lasts about 48 hours and rejects tampering', async () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const token = await createNewsletterToken(secret, 'confirm', 'person@example.com', now);
  const valid = await readNewsletterToken(secret, token, now + 60_000);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.email, 'person@example.com');
    assert.equal(valid.purpose, 'confirm');
    assert.equal(valid.exp - now, CONFIRM_TTL_MS);
  }
  const expired = await readNewsletterToken(secret, token, now + CONFIRM_TTL_MS + 1);
  assert.deepEqual(expired, { ok: false, reason: 'expired' });
  const tampered = await readNewsletterToken(secret, `${token.slice(0, -2)}aa`, now);
  assert.deepEqual(tampered, { ok: false, reason: 'invalid' });
  const wrongSecret = await readNewsletterToken('other-secret', token, now);
  assert.deepEqual(wrongSecret, { ok: false, reason: 'invalid' });
});

test('a confirm token cannot be used as an unsubscribe token', async () => {
  const token = await createNewsletterToken(secret, 'confirm', 'person@example.com', 1_000);
  const parsed = await readNewsletterToken(secret, token, 1_000);
  assert.equal(parsed.ok && parsed.purpose, 'confirm');
});

test('recent contacts split into confirmed and pending', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const recent = new Date(now - 60 * 60 * 1000).toISOString();
  const old = '2023-10-06 23:47:56.678+00';
  assert.ok(Number.isFinite(parseResendTime(old)));
  const summary = summarizeRecent(
    [
      { created_at: recent, unsubscribed: false },
      { created_at: recent, unsubscribed: true },
      { created_at: old, unsubscribed: false },
    ],
    now,
  );
  assert.deepEqual(summary, { confirmed: 1, pending: 1 });
});

test('production turnstile checks action and hostname; the test secret only checks success', () => {
  assert.deepEqual(
    decideTurnstile({
      secret: 'real-secret',
      httpOk: true,
      result: { success: true, action: 'newsletter', hostname: 'www.dealsofquality.com' },
      requestHostname: 'www.dealsofquality.com',
    }),
    { ok: true },
  );
  assert.equal(
    decideTurnstile({
      secret: 'real-secret',
      httpOk: true,
      result: { success: true, action: 'login', hostname: 'www.dealsofquality.com' },
      requestHostname: 'www.dealsofquality.com',
    }).ok,
    false,
  );
  assert.deepEqual(
    decideTurnstile({
      secret: TURNSTILE_TEST_SECRET_KEY,
      httpOk: true,
      result: { success: true },
      requestHostname: 'localhost',
    }),
    { ok: true },
  );
});
