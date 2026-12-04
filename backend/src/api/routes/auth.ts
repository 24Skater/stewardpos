import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import logger from '../../utils/logger';
import { ValidationError, AuthenticationError, ForbiddenError } from '../../utils/errors';
import { authenticate, AuthRequest } from '../middleware/auth';
import { ACCOUNT_LOCKED, SHIFT_ENDED, USE_PIN_AT_TILL } from '../middleware/registerErrorCodes';
import { mintSession } from '../../services/tillSessions';
import db from '../../services/database';
import { verifyPasswordLogin } from '../../services/passwordLockout';
import { currentOrgId, runWithOrg } from '../../services/orgContext';
import { findInviteByTokenHash, findLoginIdentity, getIdentityAuthState, setIdentityPassword } from '../../services/systemDb';
import type { LoginIdentity } from '../../adapters/db/types';
import { acceptInvite } from '../../services/inviteAccept';
import { hashInviteToken, INVITE_TOKEN_PATTERN } from '../../services/inviteToken';
import { assertHostMatchesOrg } from '../../services/platform/access';
import bcrypt from 'bcryptjs';
import { BCRYPT_ROUNDS } from '../../services/hashing';
import { audit } from '../../services/audit';
import { findPasswordProblems, passwordSchema } from '../../services/passwordPolicy';
import tillRouter from './till';
import orgSwitchRouter from './orgSwitch';
import { isTillOnly } from '../../services/orgSwitch';
import { getGraceUntil } from '../../services/platform/entitlements';

const router = Router();

// `tillRouter` applies its own PIN rate limiting to `POST /` internally
// (`shiftLimiter`, shared with the PIN endpoint in `registers.ts`); it is
// deliberately not applied here to the whole subrouter, because that would
// also throttle `POST /till/assume` — a route with no PIN to brute-force,
// fenced instead by `registers:write`, an audit row, and a thirty-minute cap.
router.use('/till', tillRouter);
router.use(orgSwitchRouter);

// Validation schemas
/** Said only after the password was right, so it reveals nothing an outsider could use. */
const ACCOUNT_NOT_ACTIVE_MESSAGE = 'This account is not active. Ask an administrator to reactivate it.';

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

/** The identity's row in the org this request's host names (standalone: its only one), or null. */
async function membershipForHost(req: Request, memberships: LoginIdentity['memberships']) {
  for (const membership of memberships) {
    try {
      await assertHostMatchesOrg(req, membership.orgId);
      return membership;
    } catch (error) {
      if (!(error instanceof AuthenticationError)) throw error;
    }
  }
  return null;
}

/**
 * POST /api/auth/login
 * User login
 */
router.post('/login', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Validate input
    const { email, password } = loginSchema.parse(req.body);

    const adapter = db.getAdapter();

    // The system path finds the identity (password, lockout, linked orgs); everything after the
    // credential check runs in the one org this host names. An unknown address costs what a wrong
    // password does and answers the same.
    const identity = await findLoginIdentity(adapter, email);

    /**
     * One call owns the whole credential question: whether the password is
     * right, whether the identity is locked, the failure bookkeeping, and the
     * decoy comparison that keeps a missing account costing what a real one
     * does. See `services/passwordLockout.ts`.
     */
    const attempt = await verifyPasswordLogin(adapter, identity, password);

    // Hosted: the host names the tenant, so a person with no active row in it is refused as a wrong
    // password is, after the comparison, so this endpoint does not reveal membership.
    const membership = identity ? await membershipForHost(req, identity.memberships) : null;
    // The row for THIS host exists but is off: only a correct password hears so (a wrong one gets the generic 401).
    const inactiveHere = identity && !membership ? await membershipForHost(req, identity.inactiveMemberships) : null;

    if (identity && membership && attempt.outcome === 'invalid' && attempt.lockedUntil) {
      await runWithOrg(membership.orgId, () =>
        db.getAdapter().createAuditLog({
          userId: null,
          action: 'update',
          entity: 'user',
          entityId: membership.userId,
          after: { passwordLockedUntil: attempt.lockedUntil, reason: 'password_lockout' },
        })
      );
    }

    if (attempt.outcome === 'locked' && membership) {
      // Reached only when the password was CORRECT, so this leaks nothing an attacker does not already
      // have. Telling the person how long is left beats leaving them to wonder.
      const minutes = Math.max(1, Math.ceil((attempt.until - Date.now()) / 60_000));
      logger.warn('Refused sign-in for a locked account');
      throw new AuthenticationError(
        `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        ACCOUNT_LOCKED
      );
    }

    if (attempt.outcome === 'ok' && inactiveHere) {
      logger.warn('Refused sign-in for an inactive account');
      throw new ForbiddenError(ACCOUNT_NOT_ACTIVE_MESSAGE);
    }

    if (attempt.outcome !== 'ok' || !identity || !membership) {
      throw new AuthenticationError('Invalid credentials');
    }

    await runWithOrg(membership.orgId, async () => {
      const account = await db.getAdapter().getUserByEmail(identity.email);
      // The row the identity names, nothing else: a row the credential check never covered is refused.
      if (!account || String(account.id) !== membership.userId || account.identityId !== identity.id) {
        throw new AuthenticationError('Invalid credentials');
      }

      if (account.status !== 'active') {
        throw new ForbiddenError(ACCOUNT_NOT_ACTIVE_MESSAGE);
      }

      /**
       * The password form is the back-office door; the till has its own.
       *
       * Deliberately after the password comparison: refusing earlier would turn
       * this endpoint into an oracle for which addresses belong to cashiers.
       *
       * "Every role is `standard`" rather than "any role is `standard`" - a
       * cashier who is also a Reporter has back-office work to do, and a user
       * with no roles has no business here either way.
       */
      if (isTillOnly(account.roles as { systemRole?: string }[])) {
        logger.info('Refused password login for a till-only user');
        throw new ForbiddenError('Use your PIN at the till.', USE_PIN_AT_TILL);
      }

      await db.getAdapter().updateUserLastLogin(String(account.id));

      const { token, expiresIn } = mintSession({
        user: {
          id: String(account.id),
          email: String(account.email),
          roleIds: (account.roleIds as string[]) ?? [],
          orgId: membership.orgId,
        },
        sessionVersion: identity.sessionVersion,
      });

      logger.info('User logged in');

      res.json({
        success: true,
        data: {
          token,
          // The client cannot read the token's `exp` without decoding it; say it explicitly.
          expiresIn,
          // Hosted provisioning: the client sends the user to change the password before anything else.
          mustChangePassword: identity.mustChangePassword,
          user: {
            id: account.id,
            email: account.email,
            name: account.name,
            roleIds: account.roleIds,
            roles: account.roles,
          },
        },
      });
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: passwordSchema,
});

/**
 * POST /api/auth/password
 * Change your own password. A provisioned administrator (`mustChangePassword`) can do nothing else
 * until this succeeds: `authenticate` refuses every other route with PASSWORD_CHANGE_REQUIRED.
 */
router.post('/password', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { currentPassword, newPassword } = changePasswordSchema.parse(req.body);
    const adapter = db.getAdapter();
    const found = req.user && (await adapter.getUserByEmail(req.user.email));
    if (!found || typeof found.identityId !== 'string') throw new AuthenticationError('Current password is incorrect');
    // The sign-in check, on the identity, so a stolen token cannot guess the current password without
    // the same lockout.
    const identity = await findLoginIdentity(adapter, String(found.email));
    const check = await verifyPasswordLogin(adapter, identity?.id === found.identityId ? identity : null, currentPassword);
    if (check.outcome !== 'ok') throw new AuthenticationError('Current password is incorrect');
    const problems = findPasswordProblems(newPassword, { email: String(found.email), name: String(found.name) });
    if (problems.length > 0) throw new ValidationError(problems[0]);

    const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    // The legacy copy on users stays in step for one release (rollback); the identity is what sign-in reads.
    await adapter.updateUser(String(found.id), { passwordHash });
    await setIdentityPassword(adapter, found.identityId, passwordHash);
    await audit(req, { action: 'update', entity: 'user', entityId: String(found.id), after: { passwordChanged: true } });
    // Every older session just ended, this one included: hand back one that carries the new version.
    const state = await getIdentityAuthState(adapter, found.identityId);
    const session = mintSession({
      user: { id: String(found.id), email: String(found.email), roleIds: (found.roleIds as string[]) ?? [], orgId: currentOrgId() },
      sessionVersion: state?.sessionVersion,
    });
    res.json({ success: true, message: 'Password changed', data: session });
  } catch (error) {
    next(error instanceof z.ZodError ? new ValidationError(error.issues[0].message) : error);
  }
});

const acceptInviteSchema = z.object({
  token: z.string().regex(INVITE_TOKEN_PATTERN, 'This invite link is invalid or has expired'),
  password: z.string().min(1),
});

/**
 * POST /api/auth/invite/accept
 * Accepts the one-time link an invite mailed (a first admin, or a person an admin added). No session: the
 * token is the credential. It names its org, and the request host must be that org's host (as at sign-in),
 * so a link for org A does nothing on org B's host. Each token works once and expires after 72 hours.
 * `password` is the new password for a person with no sign-in yet, or their existing password when the
 * address already has one (which is then linked and never changed).
 */
router.post('/invite/accept', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token, password } = acceptInviteSchema.parse(req.body);
    const invite = await findInviteByTokenHash(db.getAdapter(), hashInviteToken(token));
    if (!invite) throw new ValidationError('This invite link is invalid or has expired');
    await assertHostMatchesOrg(req, invite.orgId);

    const result = await acceptInvite(invite.orgId, invite.id, password);
    if (!result.ok) throw new ValidationError(result.message);
    await runWithOrg(invite.orgId, () =>
      db.getAdapter().createAuditLog({
        userId: null,
        action: 'update',
        entity: 'user',
        entityId: result.userId,
        after: { reason: 'invite_accepted', identity: result.identity === 'existing' ? 'linked existing identity' : 'new identity' },
      })
    );
    res.json({
      success: true,
      message: result.identity === 'existing' ? 'You have joined. Sign in with your existing password.' : 'Password set. You can sign in now.',
    });
  } catch (error) {
    next(error instanceof z.ZodError ? new ValidationError(error.issues[0].message) : error);
  }
});

/**
 * POST /api/auth/logout
 * User logout
 */
router.post('/logout', authenticate, async (req: AuthRequest, res: Response) => {
  logger.info(`User logged out: ${req.user?.email}`);
  
  res.json({
    success: true,
    message: 'Logged out successfully',
  });
});

/**
 * GET /api/auth/entitlement-notice
 * Set only while the console is unreachable and the paid period is over: access continues until then.
 */
router.get('/entitlement-notice', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const graceUntil = req.orgId ? await getGraceUntil(req.orgId) : null;
    res.json({ success: true, data: { graceUntil: graceUntil === null ? null : new Date(graceUntil).toISOString() } });
  } catch (error) {
    next(error);
  }
});

/**
 * GET /api/auth/session
 * Get current session
 */
router.get('/session', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      throw new AuthenticationError('No active session');
    }

    // Get full user data from database
    const adapter = db.getAdapter();
    const user = await adapter.getUserByEmail(req.user.email);

    if (!user) {
      throw new AuthenticationError('User not found');
    }

    res.json({
      success: true,
      data: {
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          roleIds: user.roleIds,
          status: user.status,
          roles: user.roles,
        },
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/auth/refresh
 * Refresh JWT token
 */
router.post('/refresh', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.user) {
      throw new AuthenticationError('No active session');
    }

    // An assumed session is capped at TILL_SESSION_MAX_AGE precisely because it
    // bypassed device pairing. Re-minting would let a 30-minute grant be held
    // open indefinitely by the client's own refresh timer, so it is refused and
    // the admin assumes the till again.
    if (req.tillSession?.assumed) {
      throw new AuthenticationError('An assumed till session cannot be extended', SHIFT_ENDED);
    }

    // The binding is carried forward, never dropped. `authenticate` has already
    // confirmed the shift is still open, so re-minting with the same shiftId is
    // safe; minting WITHOUT it would hand back a token that outlives the shift.
    const { token, expiresIn } = mintSession({
      user: {
        id: req.user.id,
        email: req.user.email,
        roleIds: req.user.roleIds,
        orgId: currentOrgId(),
      },
      sessionVersion: req.user.sessionVersion,
      shiftId: req.tillSession?.shiftId,
      registerId: req.tillSession?.registerId,
    });

    res.json({
      success: true,
      data: { token, expiresIn },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
