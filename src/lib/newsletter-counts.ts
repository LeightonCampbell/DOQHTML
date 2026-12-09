export type AudienceContact = {
  created_at?: string;
  unsubscribed?: boolean;
};

/** Resend sometimes returns "2023-10-06 23:47:56.678+00". */
export function parseResendTime(value: string): number {
  const trimmed = value.trim();
  if (!trimmed) return Number.NaN;
  const withT = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  const normalized = withT.replace(/([+-]\d{2})$/, '$1:00');
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/**
 * Contacts created in the window, split by current status.
 * Pending means unsubscribed (double opt-in not finished). Confirmed means unsubscribed is false.
 */
export function summarizeRecent(
  contacts: AudienceContact[],
  now: number,
  windowMs = 24 * 60 * 60 * 1000,
): { confirmed: number; pending: number } {
  let confirmed = 0;
  let pending = 0;
  for (const contact of contacts) {
    const created = parseResendTime(contact.created_at ?? '');
    if (!Number.isFinite(created)) continue;
    const age = now - created;
    if (age < 0 || age > windowMs) continue;
    if (contact.unsubscribed) pending += 1;
    else confirmed += 1;
  }
  return { confirmed, pending };
}
