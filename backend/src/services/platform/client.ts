import { type JSONWebKeySet, createLocalJWKSet, decodeProtectedHeader, jwtVerify } from 'jose';

/**
 * Asks the Steward console what an organization is allowed to do.
 *
 * A vendored port of the console's reference client (steward-display `src/server/platform/client.ts`):
 * this app must install and run without any package only Steward can publish.
 *
 * Verification is offline (an EdDSA JWT against a JWKS cached 24h), and it fails open on purpose: with
 * the console unreachable, the last valid entitlement is honoured for 24h before states clamp to
 * READ_ONLY. A billing outage must never stop a till. Do not "fix" this into failing closed.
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
const DEFAULT_FAIL_OPEN_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 5_000;

export class PlatformUnavailableError extends Error {
  constructor(orgId: string, cause?: unknown) {
    super(`The Steward console is unreachable and no cached entitlement exists for org ${orgId}.`);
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
  failOpenWindowMs?: number;
  requestTimeoutMs?: number;
  onWarning?: (message: string, detail?: unknown) => void;
}

interface CacheEntry {
  org: OrgSnapshot;
  entitlements: Entitlements;
  fetchedAt: number;
}

export class PlatformClient {
  private readonly consoleUrl: string;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<CacheEntry>>();
  private jwks: JSONWebKeySet | null = null;
  private jwksFetchedAt = 0;
  private readonly doFetch: typeof globalThis.fetch;
  private readonly now: () => number;
  private readonly refreshIntervalMs: number;
  private readonly failOpenWindowMs: number;
  private readonly requestTimeoutMs: number;
  private readonly onWarning: (message: string, detail?: unknown) => void;
  private readonly serviceToken: string;

  constructor(options: PlatformClientOptions) {
    this.consoleUrl = options.consoleUrl.replace(/\/+$/, '');
    this.serviceToken = options.serviceToken;
    this.doFetch = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    this.refreshIntervalMs = options.refreshIntervalMs ?? DEFAULT_REFRESH_MS;
    this.failOpenWindowMs = options.failOpenWindowMs ?? DEFAULT_FAIL_OPEN_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.onWarning = options.onWarning ?? (() => undefined);
  }

  /** The effective state of one product for one org. Throws only when the console is down and nothing is cached (or, with `maxStaleMs`, nothing fresh enough). */
  async getState(
    orgId: string,
    product: string,
    { maxStaleMs }: { maxStaleMs?: number } = {},
  ): Promise<EntitlementState | undefined> {
    const entry = await this.getEntry(orgId);
    // For callers that cannot ride out an outage on the 24h fail-open window (billing jobs): an answer older than
    // this, served only because the console is unreachable, counts as unavailable.
    if (maxStaleMs !== undefined && this.now() - entry.fetchedAt >= maxStaleMs) {
      throw new PlatformUnavailableError(orgId);
    }
    return entry.entitlements[product]?.state;
  }

  /** Add-ons on one product's entitlement; empty when the console sends none or the product lacks write access. */
  async getAddons(orgId: string, product: string): Promise<string[]> {
    const entitlement = (await this.getEntry(orgId)).entitlements[product];
    if (!entitlement || !canWrite(entitlement.state) || !Array.isArray(entitlement.addons)) return [];
    return entitlement.addons.filter((a): a is string => typeof a === 'string');
  }

  private async getEntry(orgId: string): Promise<CacheEntry> {
    const cached = this.cache.get(orgId);
    if (cached && this.now() - cached.fetchedAt < this.refreshIntervalMs) return cached;

    const existing = this.inFlight.get(orgId);
    if (existing) return existing;
    const request = this.refresh(orgId, cached).finally(() => this.inFlight.delete(orgId));
    this.inFlight.set(orgId, request);
    return request;
  }

  private async refresh(orgId: string, cached: CacheEntry | undefined): Promise<CacheEntry> {
    try {
      const entry = await this.fetchAndVerify(orgId);
      this.cache.set(orgId, entry);
      return entry;
    } catch (error) {
      if (!cached) throw new PlatformUnavailableError(orgId, error);
      if (this.now() - cached.fetchedAt < this.failOpenWindowMs) {
        this.onWarning('Serving cached entitlements; the console is unreachable.', error);
        return cached;
      }
      this.onWarning('Console unreachable beyond the fail-open window; degrading to read-only.', error);
      return { ...cached, entitlements: clampToReadOnly(cached.entitlements) };
    }
  }

  private async fetchAndVerify(orgId: string): Promise<CacheEntry> {
    const response = await this.request(`${this.consoleUrl}/v1/orgs/${encodeURIComponent(orgId)}/entitlements`, {
      headers: { authorization: `Bearer ${this.serviceToken}` },
    });
    if (!response.ok) throw new Error(`Entitlement request failed with ${response.status}.`);

    const body = (await response.json()) as { token: string };
    const kid = decodeProtectedHeader(body.token).kid;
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
    if (claims.org?.id !== orgId) throw new Error('Entitlement token names a different organization.');
    return { org: claims.org, entitlements: claims.entitlements, fetchedAt: this.now() };
  }

  private async getJwks(force: boolean): Promise<JSONWebKeySet> {
    if (!force && this.jwks && this.now() - this.jwksFetchedAt < DEFAULT_JWKS_CACHE_MS) return this.jwks;
    const response = await this.request(`${this.consoleUrl}/.well-known/jwks.json`, {});
    if (!response.ok) {
      if (this.jwks) return this.jwks;
      throw new Error(`JWKS request failed with ${response.status}.`);
    }
    this.jwks = (await response.json()) as JSONWebKeySet;
    this.jwksFetchedAt = this.now();
    return this.jwks;
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    try {
      return await this.doFetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }
}

/** REVOKED stays revoked: an outage must not restore access somebody lost. */
function clampToReadOnly(entitlements: Entitlements): Entitlements {
  const clamped: Entitlements = {};
  for (const [key, value] of Object.entries(entitlements)) {
    if (value) clamped[key] = value.state === 'REVOKED' ? value : { ...value, state: 'READ_ONLY' };
  }
  return clamped;
}
