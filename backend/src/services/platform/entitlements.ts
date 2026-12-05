import config from '../../config';
import logger from '../../utils/logger';
import { PlatformClient, canWrite, type EntitlementState } from './client';

export const PRODUCT = 'pos';

export type EntitlementDecision =
  | { allow: true; state: EntitlementState | null }
  | { allow: false; reason: 'not_subscribed' | 'revoked' | 'read_only' };

let client: PlatformClient | null | undefined;

/**
 * The shared client, or null when the platform is not configured: a standalone install owes nobody a
 * subscription, so every check passes. Built once so the snapshot and JWKS caches do their job.
 */
export function platformClient(): PlatformClient | null {
  if (client !== undefined) return client;
  const { consoleUrl, serviceToken, entitlementGraceDays } = config.platform;
  client =
    consoleUrl && serviceToken
      ? new PlatformClient({
          consoleUrl,
          serviceToken,
          entitlementGraceDays,
          onError: (message, detail) => logger.error(`[entitlements] ${message}`, detail),
          onWarning: (message, detail) => logger.warn(`[entitlements] ${message}`, detail),
        })
      : null;
  return client;
}

/** Test seam. */
export function resetPlatformClient(next?: PlatformClient | null): void {
  client = next;
}

/**
 * ACTIVE / GRACE: full access. READ_ONLY: reads yes, writes no. REVOKED or never subscribed: no access.
 * A console outage with nothing cached allows the request: refusing would lock a church out of its till.
 */
export async function checkEntitlement(orgId: string, isMutation: boolean): Promise<EntitlementDecision> {
  const platform = platformClient();
  if (!platform) return { allow: true, state: null };

  let state: EntitlementState | undefined;
  try {
    state = await platform.getState(orgId, PRODUCT);
  } catch (error) {
    logger.warn('[entitlements] No entitlement available; allowing the request.', error);
    return { allow: true, state: null };
  }

  if (state === undefined) return { allow: false, reason: 'not_subscribed' };
  if (state === 'REVOKED') return { allow: false, reason: 'revoked' };
  if (isMutation && !canWrite(state)) return { allow: false, reason: 'read_only' };
  return { allow: true, state };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isMutationMethod(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

/**
 * Epoch millis until which access continues while the console is unreachable and the paid period is over, for
 * the admin banner; null when there is nothing to warn about (or standalone, or no entitlement to read).
 */
export async function getGraceUntil(orgId: string): Promise<number | null> {
  const platform = platformClient();
  if (!platform) return null;
  try {
    return (await platform.getStatus(orgId, PRODUCT))?.graceUntil ?? null;
  } catch {
    return null;
  }
}
