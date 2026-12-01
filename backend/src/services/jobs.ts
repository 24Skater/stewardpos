import logger from '../utils/logger';
import db from './database';
import { runWithOrg } from './orgContext';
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

/**
 * Run a sweep once per organization, each inside that org's context. One org failing is logged and
 * does not stop the others.
 */
export async function forEachOrg(name: string, fn: () => Promise<unknown>): Promise<void> {
  for (const orgId of await listOrgIds(db.getAdapter())) {
    try {
      await runWithOrg(orgId, fn);
    } catch (error) {
      logger.error(`Job ${name} failed for organization ${orgId}:`, error);
    }
  }
}
