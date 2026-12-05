import { ServiceUnavailableError } from '../utils/errors';
import type { RecurringPort } from './RecurringPort';

const refuse = (): never => {
  throw new ServiceUnavailableError('Card renewals need Stripe. Add the Stripe keys in Settings > Payments.');
};

/** Used when the org has no Stripe key: every call says so, nothing is charged. */
export const OffRecurring: RecurringPort = {
  enabled: false,
  createCustomer: async () => refuse(),
  createSetupIntent: async () => refuse(),
  attachPaymentMethod: async () => refuse(),
  charge: async () => refuse(),
};
