/**
 * Cloudflare's published always-pass dummy keys.
 * https://developers.cloudflare.com/turnstile/troubleshooting/testing/
 * Used only when the real Pages env vars are unset.
 */
export const TURNSTILE_TEST_SITE_KEY = '1x00000000000000000000AA';
export const TURNSTILE_TEST_SECRET_KEY = '1x0000000000000000000000000000000AA';

export const TURNSTILE_ACTION = 'newsletter';

export type RuntimeLocals = {
  runtime?: { env?: Record<string, string | undefined> };
};

function pick(locals: RuntimeLocals | undefined, key: string): string {
  const fromRuntime = locals?.runtime?.env?.[key];
  if (typeof fromRuntime === 'string' && fromRuntime.trim()) return fromRuntime.trim();
  const fromMeta = (import.meta.env as Record<string, string | undefined>)[key];
  if (typeof fromMeta === 'string' && fromMeta.trim()) return fromMeta.trim();
  return '';
}

export function turnstileSiteKey(locals: RuntimeLocals | undefined): string {
  return pick(locals, 'TURNSTILE_SITE_KEY') || TURNSTILE_TEST_SITE_KEY;
}

export function turnstileSecretKey(locals: RuntimeLocals | undefined): string {
  return pick(locals, 'TURNSTILE_SECRET_KEY') || TURNSTILE_TEST_SECRET_KEY;
}

export type TurnstileDecision =
  | { ok: true }
  | { ok: false; reason: string };

export function decideTurnstile(input: {
  secret: string;
  httpOk: boolean;
  result: { success?: boolean; action?: string; hostname?: string };
  requestHostname: string;
}): TurnstileDecision {
  if (!input.httpOk || input.result.success !== true) {
    return { ok: false, reason: 'rejected' };
  }
  if (input.secret === TURNSTILE_TEST_SECRET_KEY) return { ok: true };
  if (input.result.action !== TURNSTILE_ACTION) return { ok: false, reason: 'action' };
  if (!input.result.hostname || input.result.hostname !== input.requestHostname) {
    return { ok: false, reason: 'hostname' };
  }
  return { ok: true };
}

export async function verifyTurnstile(input: {
  secret: string;
  token: string;
  remoteIp: string;
  requestHostname: string;
}): Promise<TurnstileDecision> {
  if (!input.token || input.token.length > 2048) return { ok: false, reason: 'missing' };
  let response: Response;
  try {
    response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret: input.secret,
        response: input.token,
        remoteip: input.remoteIp,
      }),
    });
  } catch (error) {
    console.error('[turnstile] siteverify request failed', error instanceof Error ? error.message : 'fetch failed');
    return { ok: false, reason: 'network' };
  }
  let result: { success?: boolean; action?: string; hostname?: string } = {};
  try {
    result = (await response.json()) as { success?: boolean; action?: string; hostname?: string };
  } catch {
    return { ok: false, reason: 'body' };
  }
  return decideTurnstile({
    secret: input.secret,
    httpOk: response.ok,
    result,
    requestHostname: input.requestHostname,
  });
}
