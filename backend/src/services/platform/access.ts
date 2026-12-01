import type { Request } from 'express';
import db from '../database';
import { AuthenticationError, ForbiddenError } from '../../utils/errors';
import { findOrgIdBySlug } from '../systemDb';
import { extractTenantSlug, rootDomain } from './domain';
import { checkEntitlement, isMutationMethod, platformClient } from './entitlements';

const CACHE_TTL_MS = 60_000;
/** More tenants than one replica serves; a bound, not a tuning knob. */
const MAX_CACHED = 5_000;
/** A miss is cached too (orgId null), so a stream of random hosts costs one lookup per slug a minute. */
const cache = new Map<string, { orgId: string | null; expiresAt: number }>();

/** Test seam, and after a provision on this replica. */
export function clearHostOrgCache(): void {
  cache.clear();
}

/** The org a Host header names, or null (not a tenant host, or no such org). */
async function hostOrgId(host: string | undefined): Promise<string | null> {
  const slug = extractTenantSlug(host);
  if (!slug) return null;
  const hit = cache.get(slug);
  if (hit && hit.expiresAt > Date.now()) return hit.orgId;

  const orgId = await findOrgIdBySlug(db.getAdapter(), slug);
  if (cache.size >= MAX_CACHED) cache.clear();
  cache.set(slug, { orgId, expiresAt: Date.now() + CACHE_TTL_MS });
  return orgId;
}

/**
 * Hosted only: the host decides the tenant, so a user of another org (or any non-tenant host) is
 * refused. Standalone (no PLATFORM_ROOT_DOMAIN) is unchanged. Failures read as a plain 401: the response
 * must not tell a caller which org an account belongs to.
 */
export async function assertHostMatchesOrg(req: Request, orgId: string): Promise<void> {
  if (!rootDomain()) return;
  if ((await hostOrgId(req.headers.host)) !== orgId) throw new AuthenticationError('Not authenticated');
}

/** READ_ONLY refuses writes, REVOKED and never-subscribed refuse everything: 403, never 401, so a till keeps its session. */
export async function assertEntitled(req: Request, orgId: string): Promise<void> {
  if (!platformClient()) return; // standalone: nothing to ask
  // Only signing out, refreshing and changing your own password are exempt: a lapsed shop can still sign out, and a read-only org can clear a forced password change.
  const isMutation = isMutationMethod(req.method) && !/^\/api\/auth\/(logout|refresh|password)\/?(\?|$)/.test(req.originalUrl);
  const decision = await checkEntitlement(orgId, isMutation);
  if (decision.allow) return;
  const message =
    decision.reason === 'read_only'
      ? 'This subscription is read-only: renew it to make changes.'
      : 'StewardPOS is not active for this organization.';
  throw new ForbiddenError(message, `SUBSCRIPTION_${decision.reason.toUpperCase()}`);
}

/** Host, then subscription: every credential that names an org (session, API key, register, display) passes both. */
export async function assertTenantAccess(req: Request, orgId: string): Promise<void> {
  await assertHostMatchesOrg(req, orgId);
  await assertEntitled(req, orgId);
}
