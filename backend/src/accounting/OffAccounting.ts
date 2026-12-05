import { ServiceUnavailableError } from '../utils/errors';
import type { AccountingPort } from './AccountingPort';

const refuse = (): never => {
  throw new ServiceUnavailableError('No accounting provider is connected. The journal can still be downloaded as a CSV.');
};

/** Used when no provider is set up: every call says so, nothing is posted. */
export const OffAccounting: AccountingPort = {
  enabled: false,
  postDailySummary: async () => refuse(),
  testConnection: async () => refuse(),
};
