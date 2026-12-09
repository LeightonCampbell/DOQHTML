import { isDryRun, readNotifyEnv } from './notify';
import { createNewsletterToken, readNewsletterToken } from './newsletter-token';
import { getContact, savePendingContact, setContactSubscribed } from './resend-contacts';
import { TURNSTILE_ACTION, turnstileSecretKey, verifyTurnstile, type RuntimeLocals } from './turnstile';

const USER_ERROR =
  "Something went wrong. Please call (818) 584-7389 or email us and we'll take it from here.";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HONEYPOT_FIELDS = ['company_website', 'website_url', '_gotcha'];

type Fields = Record<string, string>;

function pick(locals: RuntimeLocals | undefined, key: string): string {
  const fromRuntime = locals?.runtime?.env?.[key];
  if (typeof fromRuntime === 'string' && fromRuntime.trim()) return fromRuntime.trim();
  const fromMeta = (import.meta.env as Record<string, string | undefined>)[key];
  if (typeof fromMeta === 'string' && fromMeta.trim()) return fromMeta.trim();
  return '';
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function clean(value: unknown, max = 500): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

async function readFields(request: Request): Promise<Fields> {
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const body = await request.json().catch(() => ({}));
    if (!body || typeof body !== 'object') return {};
    const fields: Fields = {};
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (value == null) fields[key] = '';
      else fields[key] = String(value);
    }
    return fields;
  }
  const form = await request.formData();
  const fields: Fields = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') fields[key] = value;
  }
  return fields;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clientIp(request: Request, clientAddress?: string): string {
  return (
    request.headers.get('cf-connecting-ip') ||
    clientAddress ||
    (request.headers.get('x-forwarded-for') || '').split(',')[0].trim()
  );
}

async function sendConfirmationEmail(input: {
  apiKey: string;
  from: string;
  to: string;
  confirmUrl: string;
  unsubscribeUrl: string;
}): Promise<boolean> {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${input.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: input.from,
      to: input.to,
      subject: 'Confirm your DoQuality newsletter subscription',
      html: `<div style="font-family:Georgia,serif;line-height:1.5;color:#141210">
        <h1 style="font-size:28px">Confirm your subscription</h1>
        <p>Thanks for signing up for DoQuality tips. Confirm your email and we'll send occasional service updates. This link expires in 48 hours.</p>
        <p><a href="${escapeHtml(input.confirmUrl)}" style="display:inline-block;background:#0073e6;color:#fff;text-decoration:none;padding:12px 20px;border-radius:10px">Confirm subscription</a></p>
        <p style="font-size:13px;color:#6b6560">If you did not ask for this, you can ignore the email or <a href="${escapeHtml(input.unsubscribeUrl)}">unsubscribe</a>.</p>
      </div>`,
    }),
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 500);
    console.error(`[newsletter] confirmation email failed status=${response.status} body=${body}`);
    return false;
  }
  return true;
}

/** Newsletter signups do not email the owner inbox and do not ping Telegram. */
export async function handleNewsletterSignup(
  request: Request,
  locals: RuntimeLocals | undefined,
  clientAddress?: string,
): Promise<Response> {
  let fields: Fields;
  try {
    fields = await readFields(request);
  } catch {
    return json({ success: false, error: 'We could not read that submission. Please try again.' }, 400);
  }

  if (HONEYPOT_FIELDS.some((name) => clean(fields[name], 200).length > 0)) {
    console.warn('[submission] honeypot rejected form=newsletter');
    return json({ success: true }, 200);
  }

  const email = clean(fields.email, 160).toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ success: false, error: 'Enter a valid email address.' }, 400);

  const hostname = new URL(request.url).hostname;
  const turnstile = await verifyTurnstile({
    secret: turnstileSecretKey(locals),
    token: clean(fields['cf-turnstile-response'], 2048),
    remoteIp: clientIp(request, clientAddress),
    requestHostname: hostname,
  });
  if (!turnstile.ok) {
    console.error(`[newsletter] turnstile rejected reason=${turnstile.reason} action=${TURNSTILE_ACTION}`);
    return json({ success: false, error: "We couldn't verify that request. Please try again." }, 400);
  }

  const notify = readNotifyEnv(locals);
  if (isDryRun(notify)) {
    console.info('[newsletter] dry run accepted');
    return json({ success: true, dryRun: true }, 200);
  }

  const missing: string[] = [];
  if (!notify.RESEND_API_KEY) missing.push('RESEND_API_KEY');
  if (!notify.RESEND_FROM) missing.push('RESEND_FROM');
  const audienceId = pick(locals, 'RESEND_AUDIENCE_ID');
  const signingSecret = pick(locals, 'NEWSLETTER_SIGNING_SECRET');
  if (!audienceId) missing.push('RESEND_AUDIENCE_ID');
  if (!signingSecret) missing.push('NEWSLETTER_SIGNING_SECRET');
  if (missing.length) {
    console.error(`[newsletter] Missing required env: ${missing.join(', ')}`);
    return json({ success: false, error: USER_ERROR }, 500);
  }

  const audience = { apiKey: notify.RESEND_API_KEY, audienceId };
  const saved = await savePendingContact(audience, email);
  if (!saved.ok) return json({ success: false, error: USER_ERROR }, 502);
  if (saved.alreadySubscribed) {
    return json({ success: true, alreadySubscribed: true, message: "You're already subscribed." }, 200);
  }

  const origin = new URL(request.url).origin;
  const confirmToken = await createNewsletterToken(signingSecret, 'confirm', email);
  const unsubscribeToken = await createNewsletterToken(signingSecret, 'unsubscribe', email);
  const sent = await sendConfirmationEmail({
    apiKey: notify.RESEND_API_KEY,
    from: notify.RESEND_FROM,
    to: email,
    confirmUrl: `${origin}/newsletter/confirm/?token=${encodeURIComponent(confirmToken)}`,
    unsubscribeUrl: `${origin}/newsletter/unsubscribe/?token=${encodeURIComponent(unsubscribeToken)}`,
  });
  if (!sent) return json({ success: false, error: USER_ERROR }, 502);

  return json({
    success: true,
    message: 'Check your email and confirm to finish subscribing.',
  }, 200);
}

export type NewsletterPage =
  | { view: 'confirmed' }
  | { view: 'already' }
  | { view: 'unsubscribed' }
  | { view: 'expired' }
  | { view: 'invalid' }
  | { view: 'error' };

async function applyToken(
  url: URL,
  locals: RuntimeLocals | undefined,
  purpose: 'confirm' | 'unsubscribe',
): Promise<NewsletterPage> {
  const token = url.searchParams.get('token') || '';
  const secret = pick(locals, 'NEWSLETTER_SIGNING_SECRET');
  if (!secret) {
    console.error('[newsletter] Missing required env: NEWSLETTER_SIGNING_SECRET');
    return { view: 'error' };
  }
  const parsed = await readNewsletterToken(secret, token);
  if (!parsed.ok) return { view: parsed.reason === 'expired' ? 'expired' : 'invalid' };
  if (parsed.purpose !== purpose) return { view: 'invalid' };

  const notify = readNotifyEnv(locals);
  const audienceId = pick(locals, 'RESEND_AUDIENCE_ID');
  if (isDryRun(notify)) return { view: purpose === 'confirm' ? 'confirmed' : 'unsubscribed' };
  if (!notify.RESEND_API_KEY || !audienceId) {
    const missing = [
      !notify.RESEND_API_KEY ? 'RESEND_API_KEY' : '',
      !audienceId ? 'RESEND_AUDIENCE_ID' : '',
    ].filter(Boolean);
    console.error(`[newsletter] Missing required env: ${missing.join(', ')}`);
    return { view: 'error' };
  }
  const audience = { apiKey: notify.RESEND_API_KEY, audienceId };
  if (purpose === 'confirm') {
    const existing = await getContact(audience, parsed.email);
    if (existing.ok && existing.contact.unsubscribed === false) return { view: 'already' };
    const updated = await setContactSubscribed(audience, parsed.email, true);
    return updated ? { view: 'confirmed' } : { view: 'error' };
  }
  const updated = await setContactSubscribed(audience, parsed.email, false);
  return updated ? { view: 'unsubscribed' } : { view: 'error' };
}

export function confirmFromUrl(url: URL, locals: RuntimeLocals | undefined): Promise<NewsletterPage> {
  return applyToken(url, locals, 'confirm');
}

export function unsubscribeFromUrl(url: URL, locals: RuntimeLocals | undefined): Promise<NewsletterPage> {
  return applyToken(url, locals, 'unsubscribe');
}
