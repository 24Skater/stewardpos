import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import config from '../../config';
import logger from '../../utils/logger';
import db from '../../services/database';
import { AuthenticationError, ForbiddenError } from '../../utils/errors';
import { getOpenShift, touchShift } from '../../services/registerShifts';
import { SHIFT_ENDED, REGISTER_INACTIVE } from './registerErrorCodes';
import { DEFAULT_ORG_ID, isOrgId, runWithOrg } from '../../services/orgContext';
import { findApiKeyByPrefix, findLoginUser, getIdentityAuthState } from '../../services/systemDb';
import { isHosted } from '../../services/platform/domain';
import { assertTenantAccess } from '../../services/platform/access';

/**
 * How long a shift's idle clock is left untouched before `authenticate`
 * bumps it again.
 *
 * Migration 018 says every authenticated action on a register bumps its
 * shift's activity; until now only checkout and returns actually did, so a
 * cashier scanning a large basket or waiting on a customer past
 * `idleLockSeconds` (default 300s) got a hard 401 mid-sale. Bumping on every
 * request would work too, but it is a write on the hottest path in the app —
 * this throttle makes it worthless more often than once every 30s against an
 * idle window measured in minutes, not milliseconds.
 */
const ACTIVITY_BUMP_THROTTLE_MS = 30_000;

/** What an account that must change its password may still call. */
const PASSWORD_CHANGE_ALLOWED = /^\/api\/auth\/(password|logout|session)\/?(\?|$)/;

/** A role as it hangs off the authenticated user. */
export interface AuthRole {
  id: string;
  name: string;
  systemRole?: string;
  permissions?: Record<string, { read?: boolean; write?: boolean; delete?: boolean }>;
}

/** Set when a request authenticated with an API key rather than a session. */
export interface AuthenticatedApiKey {
  id: string;
  name: string;
  scopes: ApiKeyScope[];
}

/**
 * `orders:inbound` lets a key post orders to `/api/inbound/orders` and does nothing else: it grants no
 * permission on any resource (see `roleForScopes`), so a web shop's key cannot read the store.
 */
export type ApiKeyScope = 'read' | 'write' | 'delete' | 'admin' | 'orders:inbound';

export { DEFAULT_ORG_ID };

export interface AuthRequest extends Request {
  apiKey?: AuthenticatedApiKey;
  /**
   * The tenant this request belongs to.
   *
   * Always set on an authenticated request — the default org when the user has
   * none — so a consumer never has to decide what a missing value means. The
   * rest of the request runs inside `runWithOrg(orgId)`, which is what every
   * database statement is scoped by; see docs/guides/multi-tenant.md.
   */
  orgId?: string;
  user?: {
    id: string;
    email: string;
    roleIds: string[];
    /**
     * Loaded from the database on every request, not read out of the token, so
     * a role or permission change takes effect immediately rather than at the
     * next login.
     */
    roles: AuthRole[];
    /** The sign-in identity this row belongs to; null for an unlinked local account. */
    identityId?: string | null;
    /** The identity's session version this request was authenticated at (T-62b). */
    sessionVersion?: number;
  };
  /**
   * The till session behind this request, when it is one.
   *
   * `req.user` says who; this says which shift and till they are on. `/refresh`
   * needs it to carry the binding forward — a refreshed token that dropped it
   * would be a till session laundered into one that never ends.
   */
  tillSession?: { shiftId?: string; registerId?: string; assumed?: boolean };
}

/** What `POST /api/auth/login` signs into the token. */
interface TokenClaims {
  id: string;
  email: string;
  roleIds: string[];
  /** Absent in tokens minted before orgs existed; falls back to the default. */
  orgId?: string;
  /** The identity's session version when minted (T-62b); absent means 0. */
  sv?: number;
  /**
   * Present on a PIN till session. Binds the token to a shift: the session is
   * over when the shift is, so signing out or going idle cannot leave a working
   * token behind on a shared terminal.
   */
  shiftId?: string;
  /**
   * Present on any till session. On a no-PIN register there is no shift to bind
   * to, so the register's own status is what the session lives or dies by.
   */
  registerId?: string;
  /**
   * Present when this token was minted by an admin "assuming" a till rather
   * than a cashier PINning onto one — see `services/tillSessions.ts`. Read
   * back off `req.tillSession` by `/refresh`, which refuses to extend it: a
   * session that bypassed device pairing is deliberately capped, and a cap
   * that can be refreshed by the client's own timer is not a cap.
   */
  assumed?: boolean;
  /**
   * Present on a no-PIN till session (`POST /api/auth/till` on a register
   * with `requireSignIn` off, see `api/routes/till.ts`). Its identity is the
   * register, not a `users` row, so `authenticate` must not run
   * `getUserByEmail` against it — see the branch below.
   */
  registerPrincipal?: boolean;
}

/**
 * Permissions an API key's scopes grant.
 *
 * Scopes are coarse — they say what a key may *do*, not what to. Expanding them
 * into the same per-resource shape a role carries lets `requirePermission` treat
 * a key and a person identically, rather than growing a second authorisation
 * path that could drift from the first.
 *
 * `admin` maps to the admin archetype, so it bypasses per-resource checks
 * exactly as an admin role does. That is what the scope means, and it is opt-in
 * when the key is minted.
 */
function roleForScopes(scopes: ApiKeyScope[]): AuthRole {
  const canWrite = scopes.includes('write') || scopes.includes('delete');
  const canDelete = scopes.includes('delete');
  const grant = {
    read: scopes.some((scope) => scope !== 'orders:inbound'),
    write: canWrite,
    delete: canDelete,
  };

  const resources = [
    'inventory', 'reports', 'exports', 'settings', 'users',
    'services', 'customers', 'orders', 'returns', 'discounts',
  ];

  return {
    id: 'api-key',
    name: 'API key',
    systemRole: scopes.includes('admin') ? 'admin' : undefined,
    permissions: Object.fromEntries(resources.map((resource) => [resource, grant])),
  };
}

/**
 * Authenticate an `X-API-Key` header, if one is present.
 *
 * Returns `false` when there is no key to try, so the caller can fall through to
 * session auth. A key that is present but bad rejects outright rather than
 * falling through — silently downgrading to "anonymous" would turn a typo in a
 * key into a confusing 401 from somewhere else.
 */
async function authenticateApiKey(req: AuthRequest): Promise<boolean> {
  const presented = req.headers['x-api-key'];
  const key = Array.isArray(presented) ? presented[0] : presented;
  if (!key) return false;

  // `spk_<8 hex>_<64 hex>` — the prefix is indexed, the secret is not stored.
  const prefix = key.split('_').slice(0, 2).join('_');
  // The system path: the key's org is not known until the key is found.
  const record = await findApiKeyByPrefix(db.getAdapter(), prefix);

  if (!record || record.isActive === false) {
    throw new AuthenticationError('Not authenticated');
  }
  if (record.expiresAt != null && record.expiresAt <= Date.now()) {
    throw new AuthenticationError('Not authenticated');
  }
  if (!(await bcrypt.compare(key, String(record.keyHash)))) {
    throw new AuthenticationError('Not authenticated');
  }

  const scopes = (record.scopes as ApiKeyScope[]) ?? ['read'];
  req.apiKey = { id: String(record.id), name: String(record.name), scopes };
  req.orgId = String(record.orgId);
  req.user = {
    id: `api-key:${record.id}`,
    email: `api-key:${record.name}`,
    roleIds: [],
    roles: [roleForScopes(scopes)],
  };
  return true;
}

/** Best-effort, inside the request's org: a failure to stamp last-used must not fail the request. */
function recordApiKeyUse(keyId: string): void {
  db.getAdapter()
    .updateApiKeyLastUsed(keyId)
    .catch((error: unknown) => logger.warn('Could not record API key usage', error));
}

/**
 * Which org a session token acts for, decided before anything is read in it. Tokens carry the claim;
 * only one minted before orgs existed falls back to the system lookup of its user.
 */
async function orgForClaims(claims: TokenClaims): Promise<string> {
  if (claims.orgId) {
    if (!isOrgId(claims.orgId)) throw new AuthenticationError('Not authenticated');
    return claims.orgId;
  }
  if (claims.registerPrincipal) {
    // Hosted, a register token must name its org: the default org is a single-shop fallback.
    if (isHosted()) throw new AuthenticationError('Not authenticated');
    return DEFAULT_ORG_ID;
  }
  const user = await findLoginUser(db.getAdapter(), claims.email);
  if (!user) throw new AuthenticationError('Not authenticated');
  return user.orgId;
}

/**
 * The identity behind a session, read from the system path (one indexed lookup). A password session whose
 * version is not the identity's current one was minted before a password change, reset or lockout, and
 * is refused. Till sessions (PIN, shift or register bound) rest on a device, not the password, so only
 * the forced-change flag applies to them. An unlinked local account has no identity and no check.
 */
async function identityStateFor(user: Record<string, unknown>, claims: TokenClaims) {
  if (typeof user.identityId !== 'string') return null;
  const state = await getIdentityAuthState(db.getAdapter(), user.identityId);
  // An admin's assumed register session is minted from a password session, so it keeps the version check.
  const isPinTillSession = Boolean((claims.shiftId || claims.registerId) && !claims.assumed);
  if (!state || (!isPinTillSession && state.sessionVersion !== (claims.sv ?? 0))) {
    throw new AuthenticationError('Not authenticated');
  }
  return state;
}

function readBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;

  const token = header.substring(7).trim();
  return token || null;
}

/**
 * Verify the token and load the user behind it.
 *
 * The database read is the point: a token stays cryptographically valid until it
 * expires, so trusting its claims alone means a deactivated or deleted account
 * keeps full access for the rest of the token's lifetime. Loading the user lets
 * `status !== 'active'` and deletion take effect on the next request.
 *
 * Failures are deliberately indistinguishable to the caller - a missing token, a
 * forged one, a deleted user, and a suspended user all return the same 401, so
 * the endpoint cannot be used to probe which accounts exist.
 */
export async function authenticate(req: AuthRequest, _res: Response, next: NextFunction) {
  try {
    // An API key is an alternative credential, not a lesser one: it produces the
    // same `req.user` shape so every downstream permission check is unchanged.
    if (await authenticateApiKey(req)) {
      const keyId = req.apiKey!.id;
      await assertTenantAccess(req, req.orgId!);
      return runWithOrg(req.orgId!, () => {
        recordApiKeyUse(keyId);
        next();
      });
    }

    const token = readBearerToken(req);
    if (!token) {
      throw new AuthenticationError('Not authenticated');
    }

    let claims: TokenClaims;
    try {
      claims = jwt.verify(token, config.jwt.secret) as TokenClaims;
    } catch (error) {
      // TokenExpiredError extends JsonWebTokenError, so it has to be tested
      // first or an expired token reports itself as merely invalid.
      if (error instanceof jwt.TokenExpiredError) {
        throw new AuthenticationError('Session expired');
      }
      if (error instanceof jwt.JsonWebTokenError) {
        throw new AuthenticationError('Not authenticated');
      }
      throw error;
    }

    const orgId = await orgForClaims(claims);
    await assertTenantAccess(req, orgId);
    await runWithOrg(orgId, async () => {
      await loadSession(req, claims, orgId);
      next();
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Everything `authenticate` reads about a session, run inside its org: the user (or the register, for
 * a no-PIN till session), then the shift and register the token is bound to. Throws to refuse.
 */
async function loadSession(req: AuthRequest, claims: TokenClaims, orgId: string): Promise<void> {
  if (claims.registerPrincipal) {
    // A no-PIN till session's identity is the register, not a row in
    // `users` — its email is the synthetic `register:<id>` minted by
    // `routes/till.ts`, which `getUserByEmail` can never resolve. Build
    // `req.user` straight from the token instead, the same way
    // `authenticateApiKey` above builds one for a non-human caller,
    // rather than weakening the lookup for every other session.
    req.orgId = orgId;
    req.user = {
      id: claims.id,
      email: claims.email,
      roleIds: [],
      roles: [],
    };
  } else {
    const user = await db.getAdapter().getUserByEmail(claims.email);
    if (!user || user.status !== 'active') {
      throw new AuthenticationError('Not authenticated');
    }
    const state = await identityStateFor(user, claims);

    // A provisioned administrator changes the temporary password before anything else.
    // An unlinked row has no identity; its own flag still applies.
    const mustChange = state ? state.mustChangePassword : user.mustChangePassword === true;
    if (mustChange && !PASSWORD_CHANGE_ALLOWED.test(req.originalUrl)) {
      throw new ForbiddenError('Change your password to continue.', 'PASSWORD_CHANGE_REQUIRED');
    }

    // A token outlives a change, so a user moved to another org since it was
    // minted is refused here (and signs in again) rather than acting in the old one.
    if (String(user.orgId) !== orgId) {
      throw new AuthenticationError('Not authenticated');
    }
    req.orgId = orgId;
    req.user = {
      id: String(user.id),
      email: String(user.email),
      roleIds: (user.roleIds as string[]) || [],
      roles: (user.roles as AuthRole[]) || [],
      ...(state ? { identityId: String(user.identityId), sessionVersion: state.sessionVersion } : {}),
    };
  }

  // A till session is only as alive as the thing that opened it. Checked
  // after `req.user` is built so the failure path is identical for every
  // caller, and skipped entirely for a password session, which carries
  // none of these claims.
  if (claims.shiftId || claims.registerId || claims.assumed) {
    req.tillSession = { shiftId: claims.shiftId, registerId: claims.registerId, assumed: claims.assumed };
  }

  // Both claims are validated, not one. A PIN session carries both, and the
  // register half is what makes a revoked till stop working: ending the
  // shift on revoke/retire/disable (services/registers.ts,
  // registerEnrolment.ts) is the primary defence, but a shift that somehow
  // outlives its register — a race, a manual DB edit — must not keep
  // authorizing either. An `else if` here previously let a revoked
  // register's PIN sessions keep working until the shift merely went idle.
  if (claims.shiftId) {
    const shift = await db.getAdapter().getRegisterShiftById(claims.shiftId);
    // `getOpenShift` rather than reading `endedAt` here: it is the single
    // place idle expiry is decided, so a session and its shift can never
    // disagree about whether the cashier has walked away.
    const open = shift ? await getOpenShift(db.getAdapter(), String(shift.registerId)) : null;
    if (!open || String(open.id) !== claims.shiftId) {
      throw new AuthenticationError('That shift has ended', SHIFT_ENDED);
    }
    // The token's register must be the shift's own. Nothing else asserts
    // this, and `/refresh` copies `registerId` forward into every future
    // token, so a mismatch here would otherwise ride along indefinitely.
    if (claims.registerId && String(open.registerId) !== claims.registerId) {
      throw new AuthenticationError('That shift has ended', SHIFT_ENDED);
    }

    const sinceActivity = Date.now() - Number(open.lastActivityAt);
    if (sinceActivity > ACTIVITY_BUMP_THROTTLE_MS) {
      await touchShift(db.getAdapter(), claims.shiftId);
    }
  }

  if (claims.registerId) {
    const register = await db.getAdapter().getRegisterById(claims.registerId);
    if (!register || register.status !== 'active') {
      throw new AuthenticationError('That register is no longer active', REGISTER_INACTIVE);
    }
  }
}

/**
 * Attach the user when a valid token is present, but let anonymous callers past.
 *
 * For endpoints whose response varies by caller without requiring one. Any
 * problem - bad token, unknown or suspended user - simply leaves `req.user`
 * unset rather than rejecting.
 */
export async function optionalAuth(req: AuthRequest, _res: Response, next: NextFunction) {
  try {
    const token = readBearerToken(req);
    if (!token) return next();

    const claims = jwt.verify(token, config.jwt.secret) as TokenClaims;
    const orgId = await orgForClaims(claims);
    await assertTenantAccess(req, orgId);
    const user = await runWithOrg(orgId, () => db.getAdapter().getUserByEmail(claims.email));

    if (user && user.status === 'active' && String(user.orgId) === orgId) {
      await identityStateFor(user, claims);
      req.orgId = orgId;
      req.user = {
        id: String(user.id),
        email: String(user.email),
        roleIds: (user.roleIds as string[]) || [],
        roles: (user.roles as AuthRole[]) || [],
      };
    }
  } catch {
    // Anonymous is a valid outcome here; never fail the request.
  }

  // Anonymous callers carry no org, so anything they reach that reads the database fails loudly.
  if (req.orgId) return runWithOrg(req.orgId, next);
  next();
}
