import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The organization the current request or job acts for.
 *
 * Postgres reads it on every statement (see `adapters/db/orgScopedPool.ts`), which sets it as
 * `app.org_id` for that statement's transaction; row-level security keys off that setting. A
 * statement with no org fails rather than guessing one: see docs/guides/multi-tenant.md.
 */
const store = new AsyncLocalStorage<string>();

/**
 * The organization every existing row implicitly belongs to.
 *
 * A fixed id, matching migration 014, so the fallback needs no lookup on the
 * request path and a token minted before orgs existed still resolves to a real
 * organization rather than to `undefined`.
 */
export const DEFAULT_ORG_ID = '00000000-0000-0000-0000-000000000001';

/** Strict: the value is interpolated into SQL by the pool wrapper, so nothing else may get through. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class OrgContextMissingError extends Error {
  constructor() {
    super('No organization context: this database call ran outside runWithOrg');
    this.name = 'OrgContextMissingError';
  }
}

export function isOrgId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/** Run `fn`, and everything it awaits or schedules, as `orgId`. */
export function runWithOrg<T>(orgId: string, fn: () => T): T {
  if (!isOrgId(orgId)) throw new Error('Organization id is not a UUID');
  return store.run(orgId, fn);
}

export function currentOrgId(): string {
  const orgId = store.getStore();
  if (!orgId) throw new OrgContextMissingError();
  return orgId;
}
