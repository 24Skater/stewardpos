/**
 * Encrypt payment credentials that were saved before encryption existed.
 *
 * The upgrade path. Setting `CREDENTIALS_KEY` protects everything saved from
 * that moment on, but a shop that configured Stripe last year still has its key
 * sitting in the clear — and the thing that leaks is a backup taken today, of
 * rows written any time.
 *
 * Safe to run repeatedly: a value already encrypted is left alone, so this can
 * be part of a deploy rather than a thing somebody has to remember exactly once.
 *
 *   npm run encrypt-credentials
 */

import db, { type DatabaseAdapter } from '../src/services/database';
import { runWithOrg } from '../src/services/orgContext';
import { listOrgIds } from '../src/services/systemDb';
import logger from '../src/utils/logger';
import { encryptSecret, isEncrypted, encryptionAvailable } from '../src/services/credentialCrypto';

async function main(): Promise<void> {
  if (!encryptionAvailable()) {
    logger.error(
      'CREDENTIALS_KEY is not set, so there is nothing to encrypt these with. ' +
        'Generate one with: openssl rand -base64 32'
    );
    process.exitCode = 1;
    return;
  }

  const connected = await db.testConnection();
  if (!connected) {
    logger.error('Could not connect to the database.');
    process.exitCode = 1;
    return;
  }

  // Settings are per organization (the system path lists them), and each is rewritten in its own org.
  const adapter = db.getAdapter();
  let changed = 0;
  for (const orgId of await listOrgIds(adapter)) {
    changed += await runWithOrg(orgId, () => encryptOrgCredentials(adapter));
  }

  if (changed === 0) {
    logger.info('Every stored credential is already encrypted, or none are stored.');
  } else {
    logger.info(`Encrypted ${changed} credential(s). Keep CREDENTIALS_KEY safe — without it these cannot be read back.`);
  }
  await db.close();
}

/** Encrypts the current org's plaintext credentials and returns how many it changed. */
async function encryptOrgCredentials(adapter: DatabaseAdapter): Promise<number> {
  const settings = (await adapter.getSettings()) as Record<string, unknown> | null;
  const config = (settings?.config as Record<string, unknown>) ?? {};
  const credentials = config.terminalCredentials as Record<string, unknown> | null | undefined;
  if (!credentials || Object.keys(credentials).length === 0) return 0;

  const updated: Record<string, unknown> = {};
  let changed = 0;

  for (const [name, value] of Object.entries(credentials)) {
    if (typeof value === 'string' && value && !isEncrypted(value)) {
      updated[name] = encryptSecret(value);
      changed += 1;
      // The name only. Logging the value here would defeat the whole exercise
      // by writing the plaintext key into a log file instead of a database.
      logger.info(`Encrypted ${name}`);
    } else {
      updated[name] = value;
    }
  }

  if (changed > 0) {
    await adapter.updateSettings({
      ...(settings ?? {}),
      config: { ...config, terminalCredentials: updated },
    });
  }
  return changed;
}

main().catch(async (error) => {
  logger.error('Failed to encrypt credentials:', error);
  await db.close().catch(() => undefined);
  process.exitCode = 1;
});
