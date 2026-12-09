import { listAudienceContacts } from '../../../src/lib/resend-contacts';
import { summarizeRecent } from '../../../src/lib/newsletter-counts';

type Env = {
  RESEND_API_KEY?: string;
  RESEND_AUDIENCE_ID?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
};

function missing(env: Env): string[] {
  const names: string[] = [];
  if (!env.RESEND_API_KEY) names.push('RESEND_API_KEY');
  if (!env.RESEND_AUDIENCE_ID) names.push('RESEND_AUDIENCE_ID');
  if (!env.TELEGRAM_BOT_TOKEN) names.push('TELEGRAM_BOT_TOKEN');
  if (!env.TELEGRAM_CHAT_ID) names.push('TELEGRAM_CHAT_ID');
  return names;
}

async function sendTelegram(env: Env, text: string): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: env.TELEGRAM_CHAT_ID,
      text,
      disable_web_page_preview: true,
    }),
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 300);
    throw new Error(`status=${response.status} body=${body}`);
  }
}

export async function runDigest(env: Env, now = Date.now()): Promise<string> {
  const absent = missing(env);
  if (absent.length) {
    const text = `DoQuality newsletter digest skipped. Missing ${absent.join(', ')}.`;
    console.error(`[newsletter-digest] ${text}`);
    return text;
  }
  const contacts = await listAudienceContacts({
    apiKey: env.RESEND_API_KEY!,
    audienceId: env.RESEND_AUDIENCE_ID!,
  });
  const text = contacts
    ? (() => {
        const summary = summarizeRecent(contacts, now);
        return `DoQuality newsletter, last 24 hours\nConfirmed: ${summary.confirmed}\nPending: ${summary.pending}`;
      })()
    : 'DoQuality newsletter digest could not read the audience. Check RESEND_API_KEY access and RESEND_AUDIENCE_ID.';
  await sendTelegram(env, text);
  return text;
}

export default {
  async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runDigest(env).catch((error) => {
      console.error('[newsletter-digest] failed', error instanceof Error ? error.message : 'unknown');
    }));
  },
  async fetch(): Promise<Response> {
    return new Response('DoQuality newsletter digest runs on its daily cron.', {
      headers: { 'Cache-Control': 'no-store' },
    });
  },
};
