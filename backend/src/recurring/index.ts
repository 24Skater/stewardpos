import db from '../services/database';
import { readTerminalCredentials } from '../services/terminalGateway';
import { OffRecurring } from './OffRecurring';
import { StripeRecurring } from './StripeRecurring';
import type { RecurringPort } from './RecurringPort';

/** The current org's processor, read from its own settings row on every call. */
export async function resolveRecurring(): Promise<RecurringPort> {
  const settings = (await db.getAdapter().getSettings()) as ({ currency?: string } & Record<string, unknown>) | null;
  const key = readTerminalCredentials(settings).stripeSecretKey;
  return typeof key === 'string' && key ? new StripeRecurring(key, settings?.currency) : OffRecurring;
}
