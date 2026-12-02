import logger from '../utils/logger';
import db from './database';
import { runWithOrg } from './orgContext';
import { canWrite } from './platform/client';
import { PRODUCT, platformClient } from './platform/entitlements';
import { listOrgIds } from './systemDb';

/**
 * Run `fn` every `intervalMs`. A run that is still going when the next tick
 * fires is skipped, so a slow pass never stacks up behind itself. Errors are
 * logged and the schedule carries on.
 */
export function startJob(name: string, intervalMs: number, fn: () => Promise<void>): NodeJS.Timeout {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } catch (error) {
      logger.error(`Job ${name} failed:`, error);
    } finally {
      running = false;
    }
  }, intervalMs);
  // Do not keep the process alive just for the schedule.
  timer.unref();
  return timer;
}

export interface ForEachOrgOptions {
  /** 'active' skips orgs whose subscription does not allow writes; use it for jobs that bill or post. Default 'any'. */
  requires?: 'any' | 'active';
}

/** How old a cached entitlement may be, during a console outage, and still let a job bill or post. */
const JOB_MAX_STALE_MS = 15 * 60 * 1000;

/**
 * True when the org may be billed or posted for. Unlike request gating, an outage is not ridden out on the
 * cache for 24h: an unreadable or too-stale entitlement throws, so the caller skips the org. A delayed run is
 * cheap, billing a revoked org is not. Standalone installs owe no subscription.
 */
async function isActive(orgId: string): Promise<boolean> {
  const platform = platformClient();
  if (!platform) return true;
  const state = await platform.getState(orgId, PRODUCT, { maxStaleMs: JOB_MAX_STALE_MS });
  return canWrite(state);
}

/**
 * Run a sweep once per organization, each inside that org's context. One org failing is logged and
 * does not stop the others. With `requires: 'active'`, an org that is not entitled, or whose entitlement
 * cannot be read, is skipped; each such run logs how many were skipped.
 */
export async function forEachOrg(
  name: string,
  fn: () => Promise<unknown>,
  { requires = 'any' }: ForEachOrgOptions = {},
): Promise<void> {
  let skipped = 0;
  for (const orgId of await listOrgIds(db.getAdapter())) {
    if (requires === 'active') {
      let active = false;
      try {
        active = await isActive(orgId);
      } catch (error) {
        logger.error(`Job ${name} could not read the entitlement for organization ${orgId}; skipping it:`, error);
      }
      if (!active) {
        skipped++;
        continue;
      }
    }
    try {
      await runWithOrg(orgId, fn);
    } catch (error) {
      logger.error(`Job ${name} failed for organization ${orgId}:`, error);
    }
  }
  if (requires === 'active') logger.info(`Job ${name} skipped ${skipped} organization(s) that are not active.`);
}
