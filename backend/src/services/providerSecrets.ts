/**
 * Email and SMS provider secrets never leave the server. GET /settings replaces each with a
 * `<name>Configured: true` flag; PUT keeps the stored value when the field comes back blank.
 * Other credential fields (host, from, domain, accountSid...) are not secret and pass through.
 */

const CHANNELS = ['email', 'sms'] as const;
const SECRET_FIELDS = ['apiKey', 'password', 'authToken', 'token'] as const;
const FLAG = /Configured$/;

type Bag = Record<string, unknown>;
const isBag = (v: unknown): v is Bag => typeof v === 'object' && v !== null && !Array.isArray(v);
const filled = (v: unknown): boolean => typeof v === 'string' && v !== '';

/** A copy of `providers` with every email/SMS secret swapped for a `Configured` flag. */
export function redactProviderSecrets(providers: unknown): unknown {
  if (!isBag(providers)) return providers;
  const out: Bag = { ...providers };
  for (const channel of CHANNELS) {
    const entry = providers[channel];
    if (!isBag(entry) || !isBag(entry.credentials)) continue;
    const credentials: Bag = { ...entry.credentials };
    for (const field of SECRET_FIELDS) {
      if (field in credentials) {
        if (filled(credentials[field])) credentials[`${field}Configured`] = true;
        delete credentials[field];
      }
    }
    out[channel] = { ...entry, credentials };
  }
  return out;
}

/**
 * Incoming providers with blank secrets filled from what is stored, for the same provider only
 * (switching SendGrid to Mailgun must not carry the old key over). `*Configured` flags are dropped.
 */
export function keepStoredProviderSecrets(incoming: Bag, stored: unknown): Bag {
  const out: Bag = { ...incoming };
  for (const channel of CHANNELS) {
    const entry = incoming[channel];
    if (!isBag(entry) || !isBag(entry.credentials)) continue;
    const storedEntry = isBag(stored) ? stored[channel] : undefined;
    const sameProvider = isBag(storedEntry) && storedEntry.provider === entry.provider;
    const storedCredentials = sameProvider && isBag(storedEntry.credentials) ? storedEntry.credentials : {};

    const credentials: Bag = {};
    for (const [key, value] of Object.entries(entry.credentials)) {
      if (!FLAG.test(key)) credentials[key] = value;
    }
    for (const field of SECRET_FIELDS) {
      if (!filled(credentials[field]) && filled(storedCredentials[field])) credentials[field] = storedCredentials[field];
    }
    out[channel] = { ...entry, credentials };
  }
  return out;
}
