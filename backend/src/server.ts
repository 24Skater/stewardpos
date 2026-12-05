import config from './config';
import logger from './utils/logger';
import db from './services/database';
import { verifyStorage } from './storage';
import { assertAppRoleIsSafe } from './services/dbSelfCheck';
import app from './app';
import { warnIfCredentialsUnprotected } from './services/credentialCrypto';

import { forEachOrg, startJob } from './services/jobs';
import { claimDueDeliveries } from './services/systemDb';
import { runDeliveries } from './services/webhookDelivery';
import { expireDue, GIFT_CARD_EXPIRY_SWEEP_MS } from './services/giftCards';
import { expireLoyaltyPoints, LOYALTY_EXPIRY_SWEEP_MS } from './loyalty';
import { sweepStaleEntries, TIME_CLOCK_SWEEP_MS } from './services/timeClock';
import { markOverdue, INVOICE_OVERDUE_SWEEP_MS } from './services/invoices';
import { postPendingDays, QBO_POST_SWEEP_MS } from './services/qboSync';
import { runRenewals, MEMBERSHIP_RENEWAL_SWEEP_MS } from './services/memberships';

const WEBHOOK_JOB_INTERVAL_MS = 15_000;
const PORT = config.port;
const HOST = config.host;

const startServer = async () => {
  try {
    // Test database connection
    logger.info('Testing database connection...');
    const isConnected = await db.testConnection();

    if (!isConnected) {
      logger.error('Failed to connect to database');
      process.exit(1);
    }

    logger.info('✅ Database connection successful');

    // Refuses to start when DB_USER is a superuser, bypasses RLS, or owns anything.
    await assertAppRoleIsSafe();

    // Before the port opens, not on the first upload: a bucket that does not
    // exist or a volume mounted read-only is a configuration mistake, and the
    // useful moment to report one is at startup with the operator watching.
    await verifyStorage();

    /**
     * Say something if live payment credentials are sitting in the clear.
     *
     * At startup rather than per request: this is a property of the install,
     * and a warning on every card charge is one nobody reads. Not fatal —
     * refusing to boot would take a working shop offline on upgrade over a
     * condition it has had all along — but loud, and it names the fix.
     */
    try {
      await forEachOrg('credential-check', async () => {
        const settings = await db.getAdapter().getSettings();
        const config = (settings?.config as Record<string, unknown>) ?? {};
        warnIfCredentialsUnprotected(
          config.terminalCredentials as Record<string, unknown> | null | undefined
        );
      });
    } catch (error) {
      logger.warn('Could not check how payment credentials are stored:', error);
    }

    startJob('webhook-delivery', WEBHOOK_JOB_INTERVAL_MS, () => {
      const adapter = db.getAdapter();
      return runDeliveries({
        claimDueDeliveries: (limit) => claimDueDeliveries(adapter, limit),
        markDelivery: (id, mark) => adapter.markDelivery(id, mark),
        getDeliveryContactScope: (id) => adapter.getDeliveryContactScope(id),
        getSettings: () => adapter.getSettings(),
      });
    });
    startJob('gift-card-expiry', GIFT_CARD_EXPIRY_SWEEP_MS, () => forEachOrg('gift-card-expiry', () => expireDue()));
    startJob('loyalty-expiry', LOYALTY_EXPIRY_SWEEP_MS, () => forEachOrg('loyalty-expiry', () => expireLoyaltyPoints()));
    startJob('membership-renewals', MEMBERSHIP_RENEWAL_SWEEP_MS, () => forEachOrg('membership-renewals', () => runRenewals(new Date()), { requires: 'active' }));
    startJob('qbo-post', QBO_POST_SWEEP_MS, () => forEachOrg('qbo-post', () => postPendingDays(), { requires: 'active' }));
    startJob('invoice-overdue', INVOICE_OVERDUE_SWEEP_MS, () => forEachOrg('invoice-overdue', () => markOverdue()));

    startJob('time-clock-stale', TIME_CLOCK_SWEEP_MS, () => forEachOrg('time-clock-stale', () => sweepStaleEntries()));

    app.listen(PORT, HOST, () => {
      logger.info(`🚀 Server running on http://${HOST}:${PORT}`);
      logger.info(`📊 Environment: ${config.nodeEnv}`);
      logger.info(`🗄️  Database: ${config.database.adapter}`);
      logger.info(`🖼️  Uploads: ${config.storage.adapter}`);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
};

startServer();

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('SIGTERM signal received: closing HTTP server');
  await db.close();
  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('SIGINT signal received: closing HTTP server');
  await db.close();
  process.exit(0);
});

export default app;
