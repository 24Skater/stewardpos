import { type JSONWebKeySet, createLocalJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';

/**
 * Asks the Steward console what an organization is allowed to do.
 *
 * A vendored port of the console's reference client (steward-display `src/server/platform/client.ts`):
 * this app must install and run without any package only Steward can publish.
 *
 * Verification is offline (an EdDSA JWT against a JWKS cached 24h), and it fails open on purpose: with
 * the console unreachable, access follows the last successful sync (see `applyOutageRule`): ACTIVE until the
 * period paid for ends, then a grace period, then READ_ONLY, never REVOKED. A billing outage must never stop
 * a till. Do not "fix" this into failing closed.
 */

export const ENTITLEMENT_STATES = ['ACTIVE', 'GRACE', 'READ_ONLY', 'REVOKED'] as const;
export type EntitlementState = (typeof ENTITLEMENT_STATES)[number];

export interface Entitlement {
  state: EntitlementState;
  limits: Record<string, unknown>;
  /** Paid add-ons, e.g. ['email','sms']. Absent until the console sends it (T-55). */
  addons?: unknown;
  /** Epoch seconds, or null when the entitlement has no deadline. */
  expiresAt: number | null;
}

export interface OrgSnapshot {
  id: string;
  slug: string;
  status: string;
}

type Entitlements = Record<string, Entitlement | undefined>;

/** ACTIVE and GRACE may write. READ_ONLY may not: that is the point of it. */
export function canWrite(state: EntitlementState | undefined): boolean {
  return state === 'ACTIVE' || state === 'GRACE';
}

const TOKEN_AUDIENCE = 'steward-apps';
const SIGNING_ALGORITHM = 'EdDSA';
const DEFAULT_REFRESH_MS = 60_000;
const DEFAULT_JWKS_CACHE_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_GRACE_DAYS = 14;
const REFUSAL_STATUSES = new Set([401, 403, 404]);
/** Stand-in for a billing period when the console sent no paid-through date. */
const BILLING_MONTH_MS = 30 * DAY_MS;
const DEFAULT_TIMEOUT_MS = 5_000;
/** How long after a failed refresh before the console is asked again. */
const FAILURE_BACKOFF_MS = 30_000;

/** The console answered, and the answer was no (401, 403, 404) or could not be trusted (bad token). Not an outage. */
class ConsoleRefusedError extends Error {}

export class PlatformUnavailableError extends Error {
  constructor(orgId: string, cause?: unknown, message?: string) {
    super(message ?? `The Steward console is unreachable and no cached entitlement exists for org ${orgId}.`);
    this.name = 'PlatformUnavailableError';
    this.cause = cause;
  }
}

export interface PlatformClientOptions {
  consoleUrl: string;
  /** This app's service token: stw_svc_pos_<secret>. */
  serviceToken: string;
  fetch?: typeof globalThis.fetch;
  /** Injectable clock, epoch millis. */
  now?: () => number;
  refreshIntervalMs?: number;
  /** Days of continued access after the paid period ends, console unreachable. Default 14. */
  entitlementGraceDays?: number;
  requestTimeoutMs?: number;
  onWarning?: (message: string, detail?: unknown) => void;
  onError?: (message: string, detail?: unknown) => void;
}

interface CacheEntry {
  org: OrgSnapshot;
  entitlements: Entitlements;
  /** When the console last answered. */
  fetchedAt: number;
}

type EntryResult = { entry: CacheEntry; outcome: 'fresh' | 'offline' | 'refused' };

export interface EntitlementStatus {
  state: EntitlementState;
  /** Epoch millis. Set only while the console is unreachable and the paid period is over: access continues until then. */
  graceUntil: number | null;
}

export class PlatformClient {
  private readonly consoleUrl: string;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<EntryResult>>();
  private readonly failures = new Map<string, { at: number; error: unknown }>();
  private jwks: JSONWebKeySet | null = null;
  private jwksFetchedAt = 0;
  private readonly doFetch: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly refreshIntervalMs: number;
  private readonly graceMs: number;
  private readonly requestTimeoutMs: number;
  private readonly onWarning: (message: string, detail?: unknown) => void;
  private readonly onError: (message: string, detail?: unknown) => void;
  private readonly serviceToken: string;

  constructor(options: PlatformClientOptions) {
    this.consoleUrl = options.consoleUrl.replace(/\/+$/, '');
    this.serviceToken = options.serviceToken;
    this.doFetch = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    this.refreshIntervalMs = options.refreshIntervalMs ?? DEFAULT_REFRESH_MS;
    this.graceMs = (options.entitlementGraceDays ?? DEFAULT_GRACE_DAYS) * DAY_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.onWarning = options.onWarning ?? (() => undefined);
    this.onError = options.onError ?? (() => undefined);
  }

  /**
   * The effective state of one product for one org. Throws only when nothing was ever synced; with `strict`
   * (jobs that bill or post) also when the console's last answer was a refusal, not an outage.
   */
  async getState(orgId: string, product: string, options: { strict?: boolean } = {}): Promise<EntitlementState | undefined> {
    return (await this.getStatus(orgId, product, options))?.state;
  }

  /** As `getState`, plus the end of the grace period when the answer comes from the last sync (console unreachable) and the paid period is over. */
  async getStatus(orgId: string, product: string, { strict = false }: { strict?: boolean } = {}): Promise<EntitlementStatus | undefined> {
    const { entry, outcome } = await this.getEntry(orgId);
    if (outcome === 'refused' && strict) {
      throw new PlatformUnavailableError(orgId, undefined, `The Steward console refused the entitlement request for org ${orgId}; skipping.`);
    }
    const entitlement = entry.entitlements[product];
    if (!entitlement) return undefined;
    if (outcome === 'fresh') return { state: entitlement.state, graceUntil: null };
    // A refusal keeps the last sync's deadlines but earns no outage grace.
    return applyOutageRule(entitlement, entry.fetchedAt, this.now(), outcome === 'offline' ? this.graceMs : 0);
  }

  /**
   * Add-ons on one product's entitlement; empty when the console sends none, the product lacks write access
   * (after the outage rule), or the console refused the request. Fails closed when nothing is cached.
   */
  async getAddons(orgId: string, product: string): Promise<string[]> {
    const { entry, outcome } = await this.getEntry(orgId);
    const entitlement = entry.entitlements[product];
    if (!entitlement || outcome === 'refused' || !Array.isArray(entitlement.addons)) return [];
    const state = outcome === 'fresh' ? entitlement.state : applyOutageRule(entitlement, entry.fetchedAt, this.now(), this.graceMs).state;
    if (!canWrite(state)) return [];
    return entitlement.addons.filter((a): a is string => typeof a === 'string');
  }

  private async getEntry(orgId: string): Promise<EntryResult> {
    const cached = this.cache.get(orgId);
    if (cached && this.now() - cached.fetchedAt < this.refreshIntervalMs) return { entry: cached, outcome: 'fresh' };

    // A console that just failed is not asked again straight away, or every request would sit out the timeout.
    const failure = this.failures.get(orgId);
    if (failure && this.now() - failure.at < FAILURE_BACKOFF_MS) return this.fallback(orgId, cached, failure.error);

    const existing = this.inFlight.get(orgId);
    if (existing) return existing;
    const request = this.refresh(orgId, cached).finally(() => this.inFlight.delete(orgId));
    this.inFlight.set(orgId, request);
    return request;
  }

  private async refresh(orgId: string, cached: CacheEntry | undefined): Promise<EntryResult> {
    try {
      const entry = await this.fetchAndVerify(orgId);
      this.cache.set(orgId, entry);
      this.failures.delete(orgId);
      return { entry, outcome: 'fresh' };
    } catch (error) {
      this.failures.set(orgId, { at: this.now(), error });
      if (cached && error instanceof ConsoleRefusedError) {
        this.onError(`The console refused the entitlement request (${error.message}); keeping the last synced state without any outage grace.`, error);
      } else if (cached) {
        this.onWarning('Serving the last synced entitlement; the console is unreachable.', error);
      }
      return this.fallback(orgId, cached, error);
    }
  }

  /** The answer when the console cannot give one. A definite answer is not an outage: no grace for it. */
  private fallback(orgId: string, cached: CacheEntry | undefined, error: unknown): EntryResult {
    if (!cached) throw new PlatformUnavailableError(orgId, error);
    return { entry: cached, outcome: error instanceof ConsoleRefusedError ? 'refused' : 'offline' };
  }

  private async fetchAndVerify(orgId: string): Promise<CacheEntry> {
    const response = await this.request(`${this.consoleUrl}/v1/orgs/${encodeURIComponent(orgId)}/entitlements`, {
      headers: { authorization: `Bearer ${this.serviceToken}` },
    });
    if (!response.ok) {
      throw REFUSAL_STATUSES.has(response.status)
        ? new ConsoleRefusedError(`status ${response.status}`)
        : new Error(`Entitlement request failed with ${response.status}.`);
    }

    try {
      return await this.verifyToken(orgId, response.body as { token: string });
    } catch (error) {
      if (!isTokenError(error)) throw error;
      throw new ConsoleRefusedError(`token not accepted: ${error.message}`);
    }
  }

  private async verifyToken(orgId: string, body: { token: string }): Promise<CacheEntry> {
    let kid: string | undefined;
    try {
      kid = decodeProtectedHeader(body.token).kid;
    } catch (error) {
      throw new ConsoleRefusedError(`token not readable: ${(error as Error).message}`);
    }
    let jwks = await this.getJwks(false);
    // A kid never seen means the console rotated its key: refetch once.
    if (kid && !jwks.keys.some((key) => key.kid === kid)) jwks = await this.getJwks(true);

    const { payload } = await jwtVerify(body.token, createLocalJWKSet(jwks), {
      // The configured console, never the issuer the response names for itself.
      issuer: this.consoleUrl,
      requiredClaims: ['exp'],
      audience: TOKEN_AUDIENCE,
      algorithms: [SIGNING_ALGORITHM],
      currentDate: new Date(this.now()),
      clockTolerance: 30,
    });
    const claims = payload as unknown as { org: OrgSnapshot; entitlements: Entitlements };
    // A token minted for another org must never answer for this one.
    if (claims.org?.id !== orgId) throw new ConsoleRefusedError('token names a different organization');
    return { org: claims.org, entitlements: claims.entitlements, fetchedAt: this.now() };
  }

  private async getJwks(force: boolean): Promise<JSONWebKeySet> {
    if (!force && this.jwks && this.now() - this.jwksFetchedAt < DEFAULT_JWKS_CACHE_MS) return this.jwks;
    try {
      const response = await this.request(`${this.consoleUrl}/.well-known/jwks.json`, {});
      if (!response.ok) throw new Error(`JWKS request failed with ${response.status}.`);
      const body = response.body as JSONWebKeySet | undefined;
      if (!Array.isArray(body?.keys)) throw new Error('JWKS response has no keys array.');
      this.jwks = body;
    } catch (error) {
      // Keys already held cannot verify a new kid: that is an outage, not a token to refuse.
      if (this.jwks && !force) return this.jwks;
      throw error;
    }
    this.jwksFetchedAt = this.now();
    return this.jwks;
  }

  private async request(url: string, init: RequestInit): Promise<{ ok: boolean; status: number; body?: unknown }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      const response = await this.doFetch(url, { ...init, signal: controller.signal });
      // Read here, so a body that stalls is cut off by the same timer.
      const body: unknown = response.ok ? await response.json() : undefined;
      return { ok: response.ok, status: response.status, body };
    } finally {
      clearTimeout(timer);
      // An error answer is never read, and would keep its socket open.
      controller.abort();
    }
  }
}

/** A JWT that does not verify or cannot be read (jose error codes start ERR_J). Network and JWKS fetch errors are not. */
function isTokenError(error: unknown): error is Error {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.startsWith('ERR_J');
}

/**
 * Console unreachable: access follows the last successful sync.
 * - `expiresAt` set (ACTIVE or GRACE): the console's own hard deadline (trial end, failed-payment grace end,
 *   cancel at period end; the token cannot say which). ACTIVE until then, READ_ONLY after, no added grace.
 * - ACTIVE with no `expiresAt`: paid through is unknown, so the sync time plus one month; then the grace
 *   period (`graceUntil` for the admin banner), then READ_ONLY.
 * - Anything else (READ_ONLY, REVOKED, GRACE without a deadline) stays as synced. Never REVOKED.
 */
function applyOutageRule(entitlement: Entitlement, syncedAt: number, now: number, graceMs: number): EntitlementStatus {
  const { state, expiresAt } = entitlement;
  if (state !== 'ACTIVE' && state !== 'GRACE') return { state, graceUntil: null };
  if (expiresAt !== null) return { state: now < expiresAt * 1000 ? 'ACTIVE' : 'READ_ONLY', graceUntil: null };
  if (state === 'GRACE') return { state, graceUntil: null };
  const paidThrough = syncedAt + BILLING_MONTH_MS;
  if (now < paidThrough) return { state: 'ACTIVE', graceUntil: null };
  if (now < paidThrough + graceMs) return { state: 'ACTIVE', graceUntil: paidThrough + graceMs };
  return { state: 'READ_ONLY', graceUntil: null };
}
