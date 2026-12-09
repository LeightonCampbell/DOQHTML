/** Signed newsletter links. The signing secret stays in NEWSLETTER_SIGNING_SECRET. */

export const CONFIRM_TTL_MS = 48 * 60 * 60 * 1000;
export const UNSUBSCRIBE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

export type NewsletterPurpose = 'confirm' | 'unsubscribe';

export type NewsletterToken =
  | { ok: true; purpose: NewsletterPurpose; email: string; exp: number }
  | { ok: false; reason: 'invalid' | 'expired' };

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value: string): Uint8Array | null {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((value.length + 3) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function safeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  const length = Math.max(a.length, b.length);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < length; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

async function sign(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return bytesToBase64Url(new Uint8Array(signature));
}

export async function createNewsletterToken(
  secret: string,
  purpose: NewsletterPurpose,
  email: string,
  now = Date.now(),
): Promise<string> {
  const exp = now + (purpose === 'confirm' ? CONFIRM_TTL_MS : UNSUBSCRIBE_TTL_MS);
  const payload = bytesToBase64Url(
    new TextEncoder().encode(JSON.stringify({ p: purpose, e: email, exp })),
  );
  const signature = await sign(secret, payload);
  return `${payload}.${signature}`;
}

export async function readNewsletterToken(
  secret: string,
  token: string,
  now = Date.now(),
): Promise<NewsletterToken> {
  const [payload, signature, extra] = token.split('.');
  if (!payload || !signature || extra) return { ok: false, reason: 'invalid' };
  const expected = await sign(secret, payload);
  if (!safeEqual(signature, expected)) return { ok: false, reason: 'invalid' };
  const raw = base64UrlToBytes(payload);
  if (!raw) return { ok: false, reason: 'invalid' };
  let parsed: { p?: unknown; e?: unknown; exp?: unknown };
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw)) as { p?: unknown; e?: unknown; exp?: unknown };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if ((parsed.p !== 'confirm' && parsed.p !== 'unsubscribe') || typeof parsed.e !== 'string') {
    return { ok: false, reason: 'invalid' };
  }
  if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) return { ok: false, reason: 'invalid' };
  if (parsed.exp < now) return { ok: false, reason: 'expired' };
  return { ok: true, purpose: parsed.p, email: parsed.e, exp: parsed.exp };
}
