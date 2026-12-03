import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import logger from '../../utils/logger';
import { ValidationError, AuthenticationError, ForbiddenError } from '../../utils/errors';
import { authenticate, AuthRequest } from '../middleware/auth';
import { ACCOUNT_LOCKED, SHIFT_ENDED, USE_PIN_AT_TILL } from '../middleware/registerErrorCodes';
import { mintSession } from '../../services/tillSessions';
import db from '../../services/database';
import { burnPasswordComparison, verifyPasswordLogin } from '../../services/passwordLockout';
import { currentOrgId, runWithOrg } from '../../services/orgContext';
import { findInviteByTokenHash, findLoginUser } from '../../services/systemDb';
import { acceptInvite } from '../../services/inviteAccept';
import { hashInviteToken, INVITE_TOKEN_PATTERN } from '../../services/inviteToken';
import { assertHostMatchesOrg } from '../../services/platform/access';
import bcrypt from 'bcryptjs';
import { BCRYPT_ROUNDS } from '../../services/hashing';
import { audit } from '../../services/audit';
import { findPasswordProblems, passwordSchema } from '../../services/passwordPolicy';
import tillRouter from './till';
import { getGraceUntil } from '../../services/platform/entitlements';

const router = Router();

// `tillRouter` applies its own PIN rate limiting to `POST /` internally
// (`shiftLimiter`, shared with the PIN endpoint in `registers.ts`); it is
// deliberately not applied here to the whole subrouter, because that would
// also throttle `POST /till/assume` — a route with no PIN to brute-force,
// fenced instead by `registers:write`, an audit row, and a thirty-minute cap.
router.use('/till', tillRouter);

// Validation schemas
const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

/**
 * POST /api/auth/login
 * User login
 */
router.post('/login', async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Validate input
    const { email, password } = loginSchema.parse(req.body);

    // The system path finds the account's org; everything after it runs in that org. An unknown
    // address costs what a wrong password does and answers the same.
    const found = await findLoginUser(db.getAdapter(), email);
    if (!found) {
      await burnPasswordComparison(password);
      throw new AuthenticationError('Invalid credentials');
    }

    await runWithOrg(found.orgId, async () => {
      // Get user from database
      const adapter = db.getAdapter();
      const user = await adapter.getUserByEmail(email);

      /**
       * One call owns the whole credential question: whether the password is
       * right, whether the account is locked, the failure bookkeeping, and the
       * decoy comparison that keeps a missing account costing what a real one
       * does. See `services/passwordLockout.ts`.
       *
       * It replaces three checks that used to live here. Keeping them inline
       * would have meant the lockout counter being incremented from the route,
       * and a second sign-in surface would sooner or later have grown its own
       * slightly different version - the exact drift `services/pins.ts` avoids by
       * owning PIN lockout in one function.
       */
      const attempt = await verifyPasswordLogin(adapter, user, password);

      if (attempt.outcome === 'locked') {
        // Reached only when the password was CORRECT, so this leaks nothing an
        // attacker does not already have. Telling the person how long is left
        // beats leaving them to wonder whether they have forgotten it.
        const minutes = Math.max(1, Math.ceil((attempt.until - Date.now()) / 60_000));
        logger.warn(`Refused sign-in for locked account ${email}`);
        throw new AuthenticationError(
          `Too many failed attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
          ACCOUNT_LOCKED
        );
      }

      if (attempt.outcome !== 'ok') {
        throw new AuthenticationError('Invalid credentials');
      }

      // From here on, the account is the one the check actually verified. Reading
      // it off the result rather than off the outer `user` is not only narrowing
      // for the type-checker: it means nothing below can accidentally operate on
      // a row the credential check never looked at.
      const account = attempt.user;

      // Hosted: the host names the tenant, so a user of another org is refused as a wrong password is.
      await assertHostMatchesOrg(req, found.orgId);

      // Check if user is active
      if (account.status !== 'active') {
        throw new AuthenticationError('Account is inactive');
      }

      /**
       * The password form is the back-office door; the till has its own.
       *
       * Deliberately after the password comparison: refusing earlier would turn
       * this endpoint into an oracle for which addresses belong to cashiers.
       *
       * "Every role is `standard`" rather than "any role is `standard`" — a
       * cashier who is also a Reporter has back-office work to do, and a user
       * with no roles has no business here either way.
       */
      const roles = (account.roles as { systemRole?: string }[]) ?? [];
      const isTillOnly = roles.length === 0 || roles.every((role) => role.systemRole === 'standard');
      if (isTillOnly) {
        logger.info(`Refused password login for till-only user ${email}`);
        throw new ForbiddenError('Use your PIN at the till.', USE_PIN_AT_TILL);
      }

      // Update last login
      await adapter.updateUserLastLogin(String(account.id));

      const { token, expiresIn } = mintSession({
        user: {
          id: String(account.id),
          email: String(account.email),
          roleIds: (account.roleIds as string[]) ?? [],
          orgId: found.orgId,
        },
      });

      logger.info(`User logged in: ${email}`);

      res.json({
        success: true,
        data: {
          token,
          // The client cannot read the token's `exp` without decoding it, and it
          // used to assume a 7-day lifetime regardless of what the server issued.
          // Deployed without JWT_EXPIRES_IN the server signs for 24h, so that
          // assumption left the client sitting on a dead token for six days,
          // never refreshing, 401ing on every call. Say it explicitly instead.
          expiresIn,
          // Hosted provisioning: the client sends the user to change the password before anything else.
          mustChangePassword: account.mustChangePassword === true,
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
    // The sign-in check, so a stolen token cannot guess the current password without the same lockout.
    const check = await verifyPasswordLogin(adapter, found ?? null, currentPassword);
    if (check.outcome !== 'ok') throw new AuthenticationError('Current password is incorrect');
    const user = check.user;
    const problems = findPasswordProblems(newPassword, { email: String(user.email), name: String(user.name) });
    if (problems.length > 0) throw new ValidationError(problems[0]);

    await adapter.updateUser(String(user.id), { passwordHash: await bcrypt.hash(newPassword, BCRYPT_ROUNDS) });
    await audit(req, { action: 'update', entity: 'user', entityId: String(user.id), after: { passwordChanged: true } });
    res.json({ success: true, message: 'Password changed' });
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
 * Sets the first admin's password from the one-time link provisioning mailed. No session: the token is
 * the credential. It names its org, and the request host must be that org's host (as at sign-in), so a
 * link for org A does nothing on org B's host. Each token works once and expires after 72 hours.
 */
router.post('/invite/accept', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token, password } = acceptInviteSchema.parse(req.body);
    const invite = await findInviteByTokenHash(db.getAdapter(), hashInviteToken(token));
    if (!invite) throw new ValidationError('This invite link is invalid or has expired');
    await assertHostMatchesOrg(req, invite.orgId);

    const result = await acceptInvite(invite.orgId, invite.id, password);
    if (!result.ok) throw new ValidationError(result.message);
    res.json({ success: true, message: 'Password set. You can sign in now.' });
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
