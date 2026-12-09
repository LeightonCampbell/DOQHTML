export type ResendContact = {
  id?: string;
  email?: string;
  created_at?: string;
  unsubscribed?: boolean;
};

type ResendEnv = {
  apiKey: string;
  audienceId: string;
};

async function resend(apiKey: string, path: string, init?: RequestInit): Promise<Response> {
  return fetch(`https://api.resend.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
}

export async function getContact(env: ResendEnv, email: string): Promise<
  { ok: true; contact: ResendContact } | { ok: false; status: number }
> {
  const response = await resend(env.apiKey, `/contacts/${encodeURIComponent(email)}`);
  if (response.status === 404) return { ok: false, status: 404 };
  if (!response.ok) {
    const body = (await response.text()).slice(0, 500);
    console.error(`[newsletter] contact lookup failed status=${response.status} body=${body}`);
    return { ok: false, status: response.status };
  }
  const contact = (await response.json()) as ResendContact;
  return { ok: true, contact };
}

/** Create a pending contact, or leave an existing pending contact in place. */
async function addToAudience(env: ResendEnv, email: string): Promise<void> {
  // Current Resend ids are segments. A legacy audience id returns 404 here and is still sent as audience_id.
  const segment = await resend(
    env.apiKey,
    `/contacts/${encodeURIComponent(email)}/segments/${encodeURIComponent(env.audienceId)}`,
    { method: 'POST' },
  );
  if (!segment.ok && segment.status !== 404 && segment.status !== 409) {
    const body = (await segment.text()).slice(0, 300);
    console.error(`[newsletter] add to audience failed status=${segment.status} body=${body}`);
  }
}

export async function savePendingContact(env: ResendEnv, email: string): Promise<
  { ok: true; alreadySubscribed: boolean } | { ok: false; status: number }
> {
  const existing = await getContact(env, email);
  if (existing.ok) {
    if (existing.contact.unsubscribed === false) return { ok: true, alreadySubscribed: true };
    await addToAudience(env, email);
    return { ok: true, alreadySubscribed: false };
  }
  if (existing.status !== 404) return { ok: false, status: existing.status };

  const response = await resend(env.apiKey, '/contacts', {
    method: 'POST',
    body: JSON.stringify({
      email,
      unsubscribed: true,
      audience_id: env.audienceId,
    }),
  });
  if (!response.ok && response.status !== 409) {
    const body = (await response.text()).slice(0, 500);
    console.error(`[newsletter] create contact failed status=${response.status} body=${body}`);
    return { ok: false, status: response.status };
  }
  await addToAudience(env, email);
  return { ok: true, alreadySubscribed: false };
}

export async function setContactSubscribed(env: ResendEnv, email: string, subscribed: boolean): Promise<boolean> {
  const response = await resend(env.apiKey, `/contacts/${encodeURIComponent(email)}`, {
    method: 'PATCH',
    body: JSON.stringify({ unsubscribed: !subscribed }),
  });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 500);
    console.error(`[newsletter] update contact failed status=${response.status} body=${body}`);
    return false;
  }
  return true;
}

async function listPage(env: ResendEnv, path: string, after: string): Promise<
  { ok: true; data: ResendContact[]; hasMore: boolean } | { ok: false }
> {
  const url = new URL(`https://api.resend.com${path}`);
  url.searchParams.set('limit', '100');
  if (after) url.searchParams.set('after', after);
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${env.apiKey}` },
  });
  if (!response.ok) return { ok: false };
  const body = (await response.json()) as { data?: ResendContact[]; has_more?: boolean };
  return { ok: true, data: body.data ?? [], hasMore: Boolean(body.has_more) };
}

/** Prefer the segment list. Fall back to the deprecated audience list. */
export async function listAudienceContacts(env: ResendEnv): Promise<ResendContact[] | null> {
  const paths = [`/segments/${encodeURIComponent(env.audienceId)}/contacts`, `/audiences/${encodeURIComponent(env.audienceId)}/contacts`];
  for (const path of paths) {
    const contacts: ResendContact[] = [];
    let after = '';
    let supported = true;
    for (let page = 0; page < 20; page += 1) {
      const result = await listPage(env, path, after);
      if (!result.ok) {
        supported = false;
        break;
      }
      contacts.push(...result.data);
      if (!result.hasMore || result.data.length === 0) return contacts;
      const last = result.data[result.data.length - 1]?.id;
      if (!last || last === after) return contacts;
      after = last;
    }
    if (supported && contacts.length) return contacts;
  }
  console.error('[newsletter] could not list audience contacts');
  return null;
}
