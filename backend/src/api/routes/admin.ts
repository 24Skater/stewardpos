import { parseInstantParam } from '../../services/reports';
import { tipConfigSchema } from '../../services/tips';
import { currentOrgId } from '../../services/orgContext';
import { openPriceConfigSchema } from '../../services/openPrice';
import { timeClockConfigSchema } from '../../services/timeClock';
import { donationConfigSchema } from '../../services/donations';
import { giftCardConfigSchema, giftCardPresetsSchema, offlineGiftCardCapSchema } from '../../services/giftCards';
import { loyaltyConfigSchema } from '../../loyalty';
import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { inviteUser } from '../../services/userInvites';
import { authenticate, AuthRequest } from '../middleware/auth';
import {
  authorize,
  requirePermission,
  PERMISSION_RESOURCES,
  type PermissionResource,
} from '../middleware/authorize';
import { Seeder } from '../../services/seeder';
import { resetDemoData } from '../../services/ownerDb';
import {
  clearIdentityPasswordFailures,
  ensureIdentityForUser,
  identityHasOtherOrgs,
  listIdentityLockouts,
  listOrgIds,
  setIdentityPassword,
} from '../../services/systemDb';
import { setPin, clearPin } from '../../services/pins';
import { ValidationError, NotFoundError, ForbiddenError, ConflictError } from '../../utils/errors';
import { partialUpdate } from '../../utils/zod';
import { lockoutProblem, type UserChange } from '../../services/adminLockout';
import db from '../../services/database';
import logger from '../../utils/logger';
import {
  encryptCredentials,
  decryptSecret,
  isEncrypted,
  decryptCredentials,
} from '../../services/credentialCrypto';
import { audit } from '../../services/audit';
import config from '../../config';
import { sendEmail, isPublicSmtpHost, SMTP_HOST_REFUSED } from '../../services/email';
import { redactProviderSecrets, keepStoredProviderSecrets } from '../../services/providerSecrets';
import { TEMPLATE_KEYS, defFor, getTemplate, renderParts } from '../../services/templates';
import { phoneSchema } from '../../utils/phone';
import { sendSms } from '../../services/sms';
import { hasAddon } from '../../services/platform/addons';
import { isHosted } from '../../services/platform/domain';
import componentsRoutes from './components';
import membershipsRoutes from './memberships';
import accountingRoutes from './accounting';
import { qboCallbackRouter } from './accountingQbo';
import { BCRYPT_ROUNDS } from '../../services/hashing';
import { findPasswordProblems, passwordSchema } from '../../services/passwordPolicy';
import { closeAllDisplays } from '../../services/displayHub';

const router = Router();
// The QuickBooks OAuth return carries no Bearer token; its signed single-use state authenticates it.
router.use('/accounting/qbo/callback', qboCallbackRouter);
router.use(authenticate);

// Component management routes
router.use('/components', componentsRoutes);
router.use('/memberships', membershipsRoutes);
router.use('/accounting', accountingRoutes);

// ===== User Management =====

const createUserSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  /** Standalone only. A hosted org adds people by invite, so a password sent there is ignored. */
  password: passwordSchema.optional(),
  roleIds: z.array(z.string()).min(1),
  status: z.enum(['active', 'inactive']).default('active'),
});

const updateUserSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().email().optional(),
  password: passwordSchema.optional(),
  roleIds: z.array(z.string()).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  /**
   * Whether this person may approve a manager override at a till.
   *
   * Separate from any role permission on purpose: approving an exception is
   * about who a store trusts to stand behind a decision, which is not the same
   * question as which admin screens someone may open.
   */
  canOverride: z.boolean().optional(),
});

/**
 * GET /api/admin/users
 * List all users
 */
router.get('/users', requirePermission('users', 'read'), async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const adapter = db.getAdapter();
    const users = await adapter.getAllUsers();
    // The password lock lives on the identity (T-62b); the identity id itself stays server side.
    const locks = await listIdentityLockouts(adapter, users.flatMap((u) => (typeof u.identityId === 'string' ? [u.identityId] : [])));

    // Hosted, a row with no identity is a person who has not accepted their invite: the admin may resend it.
    const hosted = isHosted();
    res.json({
      success: true,
      data: users.map(({ identityId, ...user }) => ({
        ...user,
        ...(locks.has(String(identityId)) ? { passwordLockedUntil: locks.get(String(identityId)) } : {}),
        invitePending: hosted && typeof identityId !== 'string',
      })),
    });
  } catch (error) {
    next(error);
  }
});

/**
 * A new users row signs in through an identity (T-62b). A row whose address another person's identity
 * already holds is discarded, and so is one that could not be linked: an unlinked row could not sign in.
 */
async function linkIdentity(adapter: ReturnType<typeof db.getAdapter>, userId: string): Promise<string> {
  let identityId: string | null;
  try {
    identityId = await ensureIdentityForUser(adapter, userId);
  } catch (error) {
    await adapter.deleteUser(userId).catch(() => undefined);
    throw error;
  }
  if (identityId) return identityId;
  await adapter.deleteUser(userId);
  throw new ConflictError('That email address is already in use.');
}

/**
 * POST /api/admin/users
 * Create new user
 */
router.post('/users', requirePermission('users', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userData = createUserSchema.parse(req.body);
    const adapter = db.getAdapter();

    // Hosted: the person is invited, never given a password by an admin. The answer is the same whether or
    // not the address already has a sign-in, so an org learns nothing about other orgs.
    if (isHosted()) {
      const email = userData.email.trim().toLowerCase();
      if (await adapter.getUserByEmail(email)) throw new ConflictError('A user with that email already exists in this organization.');
      const unusableHash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), BCRYPT_ROUNDS);
      const invited = await adapter.createUser({ name: userData.name, email, passwordHash: unusableHash, roleIds: userData.roleIds, status: userData.status });
      // A row with no invite behind it could never be accepted, so it does not stay.
      const inviteSent = await inviteUser(currentOrgId(), String(invited.id), email).catch(async (error: unknown) => {
        await adapter.deleteUser(String(invited.id)).catch(() => undefined);
        throw error;
      });
      await audit(req, { action: 'create', entity: 'user', entityId: String(invited.id), after: { ...invited, invited: true } });
      // inviteSent is in data too: the web client hands callers only `data`.
      res.status(201).json({ success: true, data: { ...invited, inviteSent }, inviteSent });
      return;
    }
    if (!userData.password) throw new ValidationError('Password is required');

    // The rules that need to know whose account this is. `passwordSchema` on
    // the field above cannot check them: it sees the password and nothing else,
    // and "does not contain your own email address" needs the address.
    const contextual = findPasswordProblems(userData.password, {
      email: userData.email,
      name: userData.name,
    });
    if (contextual.length > 0) {
      throw new ValidationError(contextual[0]);
    }

    // Hash password
    const passwordHash = await bcrypt.hash(userData.password, BCRYPT_ROUNDS);

    const user = await adapter.createUser({
      name: userData.name,
      email: userData.email,
      passwordHash,
      roleIds: userData.roleIds,
      status: userData.status,
    });

    await linkIdentity(adapter, String(user.id));

    logger.info(`Created user: ${user.email} (${user.id})`);
    await audit(req, { action: 'create', entity: 'user', entityId: String(user.id), after: user });

    res.status(201).json({
      success: true,
      data: user,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

/**
 * POST /api/admin/users/:id/invite
 * Send a pending person a fresh invite (hosted only). `issueInvite` deletes any earlier unused invite for
 * the row in the same transaction, so only the newest link can be accepted. The link is only mailed, never returned.
 */
router.post('/users/:id/invite', requirePermission('users', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!isHosted()) throw new ConflictError('Invitations are only sent on hosted installs.');
    const user = await db.getAdapter().getUserById(req.params.id);
    if (!user) throw new NotFoundError('User');
    if (typeof user.identityId === 'string') throw new ConflictError('This person has already accepted their invitation.');
    if (user.status !== 'active') throw new ConflictError('Reactivate this person before sending an invitation.');
    const inviteSent = await inviteUser(currentOrgId(), String(user.id), String(user.email));
    await audit(req, { action: 'update', entity: 'user', entityId: String(user.id), after: { inviteResent: true, inviteSent } });
    // Top level like the add route, and in `data` because the web client hands callers only the payload.
    res.json({ success: true, inviteSent, data: { inviteSent } });
  } catch (error) {
    next(error);
  }
});

/** Refuse a change that would leave nobody able to administer the store. */
async function refuseLockout(req: AuthRequest, change: UserChange): Promise<void> {
  const adapter = db.getAdapter();
  const [users, roles] = await Promise.all([adapter.getAllUsers(), adapter.getAllRoles()]);
  const adminRoleIds = new Set(roles.filter((r) => r.systemRole === 'admin').map((r) => String(r.id)));
  const problem = lockoutProblem(
    users.map((u) => ({ id: String(u.id), status: String(u.status), roleIds: (u.roleIds as string[]) ?? [] })),
    adminRoleIds,
    req.user?.id,
    change
  );
  if (problem) throw new ConflictError(problem);
}

/**
 * PUT /api/admin/users/:id
 * Update user
 */
router.put('/users/:id', requirePermission('users', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const userData = updateUserSchema.parse(req.body);
    const adapter = db.getAdapter();

    if (userData.status !== undefined || userData.roleIds !== undefined) {
      await refuseLockout(req, { id, status: userData.status, roleIds: userData.roleIds });
    }

    const updateData: Record<string, unknown> = { ...userData };

    const existing = userData.password || userData.email !== undefined ? await adapter.getUserById(id) : null;
    if ((userData.password || userData.email !== undefined) && !existing) throw new NotFoundError('User not found');
    // The sign-in email is the identity's, and an identity can sit in several orgs.
    if (userData.email !== undefined && userData.email !== existing?.email) {
      throw new ConflictError('A sign-in email cannot be changed here.');
    }

    let identityId: string | null = null;
    // Hash password if provided
    if (userData.password) {
      // Hosted, a person who has not accepted their invite has no sign-in to set a password on.
      if (isHosted() && typeof existing?.identityId !== 'string') {
        throw new ConflictError('This person has not accepted their invitation yet.');
      }
      // The password is the identity's, shared by every org the person works in: an admin here may set it
      // only for someone who works nowhere else, so no org can take over an account used in another.
      identityId = typeof existing?.identityId === 'string' ? existing.identityId : await ensureIdentityForUser(adapter, id);
      if (!identityId) throw new ConflictError('That email address is already in use.');
      if (await identityHasOtherOrgs(adapter, identityId, currentOrgId())) {
        throw new ConflictError('This person signs in to other organizations too, so only they can change their password.');
      }

      // Against the account's identity as it will be *after* this patch: an
      // admin renaming someone and setting a password to the new name in one
      // request should still be refused. Falls back to the stored values for
      // whichever half the patch leaves alone.
      const contextual = findPasswordProblems(userData.password, {
        email: userData.email ?? (existing?.email as string | undefined),
        name: userData.name ?? (existing?.name as string | undefined),
      });
      if (contextual.length > 0) {
        throw new ValidationError(contextual[0]);
      }

      updateData.passwordHash = await bcrypt.hash(userData.password, BCRYPT_ROUNDS);
      delete updateData.password;
    }

    const user = await adapter.updateUser(id, updateData);

    if (!user) {
      throw new NotFoundError('User not found');
    }
    // updateData.passwordHash keeps the legacy copy on users in step for one release (rollback); sign-in reads the identity.
    if (identityId && typeof updateData.passwordHash === 'string') await setIdentityPassword(adapter, identityId, updateData.passwordHash);

    logger.info(`Updated user: ${id}`);
    await audit(req, { action: 'update', entity: 'user', entityId: id, after: user });

    res.json({
      success: true,
      data: user,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

const setPinSchema = z.object({
  pin: z.string().trim(),
});

/**
 * PUT /api/admin/users/:id/pin
 *
 * Set an employee's till PIN.
 *
 * `users:write` rather than `users:delete`: issuing a PIN is granting an
 * ability, and it is the same authority that creates the employee in the first
 * place. The PIN itself is never echoed back, here or anywhere — the response
 * says only that one is now set. `services/audit.ts` redacts the field from the
 * snapshot, so the audit row records that a PIN changed without recording what
 * it changed to.
 */
router.put('/users/:id/pin', requirePermission('users', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { pin } = setPinSchema.parse(req.body);
    const adapter = db.getAdapter();

    const user = await adapter.getUserById(id);
    if (!user) {
      throw new NotFoundError('User not found');
    }

    const result = await setPin(adapter, currentOrgId(), id, pin);

    if (result === 'not_numeric') {
      throw new ValidationError('A PIN must be digits only');
    }
    if (result === 'too_short') {
      throw new ValidationError('That PIN is shorter than this store allows');
    }
    if (result === 'in_use') {
      // Deliberately does not say who holds it. Naming them would turn this
      // endpoint into a way to discover a colleague's PIN by guessing.
      throw new ConflictError('That PIN is already in use. Choose a different one.');
    }

    await audit(req, { action: 'update', entity: 'user', entityId: id, after: { pinSet: true } });

    res.json({ success: true, data: { id, pinSet: true } });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

/**
 * DELETE /api/admin/users/:id/pin
 *
 * Clear an employee's PIN, revoking their ability to sign on to a till.
 *
 * Does not end any shift they currently have open: that is a separate act, and
 * silently dropping a cashier mid-sale to revoke a credential would lose a cart.
 * The next sign-on is what fails.
 */
router.delete('/users/:id/pin', requirePermission('users', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const adapter = db.getAdapter();

    const cleared = await clearPin(adapter, id);
    if (!cleared) {
      throw new NotFoundError('User not found');
    }

    await audit(req, { action: 'update', entity: 'user', entityId: id, after: { pinSet: false } });

    res.json({ success: true, data: { id, pinSet: false } });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/admin/users/:id/pin/unlock
 *
 * Clear a PIN lockout without waiting out the fifteen minutes
 * (`services/pins.ts`). The lockout exists to blunt PIN guessing; a manager
 * standing next to the cashier has already answered the question it was asking,
 * and a shop cannot wait a quarter of an hour with a queue at the till.
 *
 * Does NOT change the PIN — the cashier's own PIN still works afterwards. Use
 * `PUT /users/:id/pin` for that.
 */
router.post(
  '/users/:id/pin/unlock',
  requirePermission('users', 'write'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const orgId = currentOrgId();
      const adapter = db.getAdapter();

      const user = await adapter.getUserById(id);
      // An out-of-org user must be indistinguishable from one that does not
      // exist at all - same guard `registers.ts` uses for its :id routes.
      if (!user || String(user.orgId) !== orgId) {
        throw new NotFoundError('User not found');
      }

      const before = { pinLockedUntil: user.pinLockedUntil, pinFailedCount: user.pinFailedCount };
      await adapter.resetPinFailures(id);
      const after = { pinLockedUntil: null, pinFailedCount: 0 };

      await audit(req, { action: 'update', entity: 'user', entityId: id, before, after });

      // Same hand-picked shape the sibling PIN routes use: never pass the
      // adapter's row straight through, since that row carries `pinHash`.
      res.json({
        success: true,
        data: { id, pinSetAt: user.pinSetAt, pinLockedUntil: after.pinLockedUntil, pinFailedCount: after.pinFailedCount },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /api/admin/users/:id/password/unlock
 *
 * Clear a password lockout without waiting it out
 * (`services/passwordLockout.ts`). The sibling of the PIN unlock above, and it
 * exists for a sharper reason: every account lockout is also a
 * denial-of-service primitive, since anyone who knows an address can hold that
 * account shut by failing on purpose. This is the answer to that - a manager
 * can put a colleague back to work immediately instead of the shop waiting on
 * an attacker's timer.
 *
 * Does NOT change the password. The account holder's own password still works
 * afterwards; use `PUT /users/:id` to actually set a new one.
 */
router.post(
  '/users/:id/password/unlock',
  requirePermission('users', 'write'),
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params;
      const orgId = currentOrgId();
      const adapter = db.getAdapter();

      const user = await adapter.getUserById(id);
      // Out-of-org must be indistinguishable from non-existent, same as the
      // PIN unlock above.
      if (!user || String(user.orgId) !== orgId) {
        throw new NotFoundError('User not found');
      }

      // The lock is the identity's, so it is cleared here only for someone who works nowhere else; a
      // person shared with another org waits it out (15 minutes), since clearing it would be that org's call too.
      const identityId = typeof user.identityId === 'string' ? user.identityId : null;
      if (!identityId) throw new NotFoundError('User not found');
      if (await identityHasOtherOrgs(adapter, identityId, orgId)) {
        throw new ConflictError('This person signs in to other organizations too. The lock clears on its own.');
      }
      await clearIdentityPasswordFailures(adapter, identityId);
      const after = { passwordLockedUntil: null, passwordFailedCount: 0 };

      await audit(req, { action: 'update', entity: 'user', entityId: id, after });

      // Hand-picked, never the adapter's row: it carries `passwordHash`.
      res.json({
        success: true,
        data: {
          id,
          passwordLockedUntil: after.passwordLockedUntil,
          passwordFailedCount: after.passwordFailedCount,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * DELETE /api/admin/users/:id
 * Delete user
 */
router.delete('/users/:id', requirePermission('users', 'delete'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const adapter = db.getAdapter();
    await refuseLockout(req, { id, deleted: true });
    const deleted = await adapter.deleteUser(id);

    if (!deleted) {
      throw new NotFoundError('User not found');
    }

    logger.info(`Deleted user: ${id}`);
    await audit(req, { action: 'delete', entity: 'user', entityId: id });

    res.json({
      success: true,
      message: 'User deleted successfully',
    });
  } catch (error) {
    next(error);
  }
});

// ===== Role Management =====

const createRoleSchema = z.object({
  name: z.string().min(1),
  systemRole: z.enum(['admin', 'supervisor', 'reporter', 'standard']).optional(),
  // Built from PERMISSION_RESOURCES rather than listed by hand. The hand-written
  // version had drifted: it named seven resources and omitted `orders`,
  // `returns`, and `discounts`, and because Zod strips unknown keys those were
  // silently discarded. A cashier role created through the admin UI came out
  // unable to take orders, with nothing to say why.
  permissions: z.object(
    Object.fromEntries(
      PERMISSION_RESOURCES.map((resource) => [
        resource,
        z.object({ read: z.boolean(), write: z.boolean(), delete: z.boolean() }),
      ])
    ) as Record<
      PermissionResource,
      z.ZodObject<{ read: z.ZodBoolean; write: z.ZodBoolean; delete: z.ZodBoolean }>
    >
  ),
});

const updateRoleSchema = partialUpdate(createRoleSchema);

/**
 * GET /api/admin/roles
 * List all roles
 */
router.get('/roles', requirePermission('users', 'read'), async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const adapter = db.getAdapter();
    const roles = await adapter.getAllRoles();

    res.json({
      success: true,
      data: roles,
    });
  } catch (error) {
    next(error);
  }
});

/**
 * POST /api/admin/roles
 * Create new role
 */
router.post('/roles', requirePermission('users', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const roleData = createRoleSchema.parse(req.body);
    const adapter = db.getAdapter();
    const role = await adapter.createRole(roleData);

    logger.info(`Created role: ${role.name} (${role.id})`);
    await audit(req, { action: 'create', entity: 'role', entityId: String(role.id), after: role });

    res.status(201).json({
      success: true,
      data: role,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

/**
 * PUT /api/admin/roles/:id
 * Update role
 */
router.put('/roles/:id', requirePermission('users', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const roleData = updateRoleSchema.parse(req.body);
    const adapter = db.getAdapter();
    // Captured first so the audit row can show what the permissions were.
    const before = await adapter.getRoleById(id);
    const role = await adapter.updateRole(id, roleData);

    if (!role) {
      throw new NotFoundError('Role not found');
    }

    logger.info(`Updated role: ${id}`);
    await audit(req, { action: 'update', entity: 'role', entityId: id, before, after: role });

    res.json({
      success: true,
      data: role,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

/**
 * DELETE /api/admin/roles/:id
 * Delete role
 */
router.delete('/roles/:id', requirePermission('users', 'delete'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const adapter = db.getAdapter();
    const before = await adapter.getRoleById(id);
    const deleted = await adapter.deleteRole(id);

    if (!deleted) {
      throw new NotFoundError('Role not found');
    }

    logger.info(`Deleted role: ${id}`);
    await audit(req, { action: 'delete', entity: 'role', entityId: id, before });

    res.json({
      success: true,
      message: 'Role deleted successfully',
    });
  } catch (error) {
    next(error);
  }
});

// ===== Settings Management =====

// Helper to validate URLs more flexibly (allows empty strings, full URLs, and relative paths)
const flexibleUrl = z.string()
  .refine(
    (val) => !val || val.startsWith('http://') || val.startsWith('https://') || val.startsWith('data:') || val.startsWith('/'),
    { message: 'Must be a valid URL starting with http://, https://, data:, or /' }
  )
  .optional()
  .nullable();

function isKnownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

const updateSettingsSchema = z.object({
  taxRateDefault: z.number().min(0).max(1).optional(),
  storeName: z.string().optional(),
  storeEmail: z.string().email().optional().nullable().or(z.literal('')),
  storePhone: z.string().optional().nullable(),
  // An unknown zone would silently make every report count in UTC; empty means UTC.
  timezone: z
    .string()
    .optional()
    .transform((value) => (value === '' ? 'UTC' : value))
    .refine((value) => value === undefined || isKnownTimeZone(value), { message: 'Unknown time zone' }),
  logoUrl: flexibleUrl,
  iconUrl: flexibleUrl,
  brandColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional().nullable().or(z.literal('')),
  // Freeform, but the one key the catalog reads back is checked here rather than
  // defended against at read time: a store that stores `"5"` and sees no change
  // to its low-stock list has been given no reason why.
  config: z
    .record(z.string(), z.any())
    .optional()
    .refine(
      (config) => {
        const threshold = config?.lowStockThreshold;
        return (
          threshold === undefined ||
          threshold === null ||
          (typeof threshold === 'number' && Number.isInteger(threshold) && threshold >= 0)
        );
      },
      { message: 'lowStockThreshold must be a whole number of units' }
    )
    .refine((config) => tipConfigSchema.safeParse(config ?? {}).success, {
      message: 'tipPresetsBps must be up to 6 whole numbers from 0 to 10000, tipAllowCustom a boolean and tipCustomCap a percent (bps up to 50000), a fixed amount in cents (up to 1000000) or none',
    }
    )
    .refine((config) => giftCardConfigSchema.safeParse(config ?? {}).success, {
      message: 'giftCardExpiryMonths must be a whole number of months from 1 to 120, or null for no expiry',
    })
    .refine((config) => loyaltyConfigSchema.safeParse(config ?? {}).success, {
      message: 'loyaltyPointsExpireMonths must be a whole number of months from 1 to 120, or null for no expiry',
    })
    .refine((config) => giftCardPresetsSchema.safeParse(config ?? {}).success, {
      message: 'giftCardPresetsCents must be up to 8 whole-cent amounts from 1 to 1000000',
    })
    .refine((config) => donationConfigSchema.safeParse(config ?? {}).success, {
      message: 'donationPresetsCents must be up to 8 whole-cent amounts, donationMaxCents whole cents of at least 1, donationLabel 1 to 40 characters and donationReceiptNote at most 300',
    })
    .refine((config) => offlineGiftCardCapSchema.safeParse(config ?? {}).success, {
      message: 'offlineGiftCardCapCents must be a whole number of cents from 0 to 1000000',
    })
    .refine((config) => timeClockConfigSchema.safeParse(config ?? {}).success, {
      message: 'overtimeHoursPerWeek must be a positive number of hours (or null) and timeClockMaxShiftHours a whole number from 1 to 48',
    })
    .refine((config) => openPriceConfigSchema.safeParse(config ?? {}).success, {
      message: 'openPriceMinCents and openPriceMaxCents must be whole cents of at least 1, with the minimum no higher than the maximum',
    }),
  // Receipt branding
  storeAddress: z.string().optional().nullable(),
  storeCity: z.string().optional().nullable(),
  storeState: z.string().optional().nullable(),
  storeZip: z.string().optional().nullable(),
  storeNumber: z.string().optional().nullable(),
  receiptLogoUrl: flexibleUrl,
  receiptHeaderText: z.string().optional().nullable(),
  receiptFooterText: z.string().optional().nullable(),
  receiptShowLogo: z.boolean().optional(),
  receiptShowBarcode: z.boolean().optional(),
  features: z.record(z.string(), z.boolean()).optional(),
  providers: z.record(z.string(), z.unknown()).optional(),
});

/**
 * GET /api/admin/settings
 * Get settings
 */
/**
 * Strip payment-processor secrets out of a settings payload.
 *
 * `config.terminalCredentials` holds live API keys - a Stripe secret key, a
 * Square access token. They are write-only by design: the settings form needs to
 * know *whether* a provider is configured, never what the key is, and anyone who
 * can read settings would otherwise walk away with the store's payment
 * credentials in a plain GET.
 *
 * The replacement flag is what the UI renders as "configured".
 */
/**
 * Live or test, from the key prefix alone.
 *
 * Never the key itself: this says which world the shop is operating in, which
 * is a thing the settings screen has to show, without handing back a secret
 * that is write-only by design.
 */
function describeKeyMode(
  credentials: Record<string, unknown> | null | undefined
): 'live' | 'test' | 'unknown' | null {
  if (!credentials) return null;

  for (const value of Object.values(credentials)) {
    if (typeof value !== 'string' || !value) continue;
    // An encrypted value hides its own prefix, which is the point — the mode is
    // read from the decrypted form at the one place that is allowed to see it.
    const key = isEncrypted(value) ? safeDecrypt(value) : value;
    if (!key) continue;
    if (key.startsWith('sk_live_') || key.startsWith('rk_live_')) return 'live';
    if (key.startsWith('sk_test_') || key.startsWith('rk_test_')) return 'test';
  }

  return Object.values(credentials).some((value) => value) ? 'unknown' : null;
}

/** Never let an unreadable credential break the settings screen. */
function safeDecrypt(value: string): string | null {
  try {
    return decryptSecret(value);
  } catch {
    return null;
  }
}

function credentialsEncrypted(
  credentials: Record<string, unknown> | null | undefined
): boolean {
  if (!credentials) return false;
  const stored = Object.values(credentials).filter((value) => typeof value === 'string' && value);
  return stored.length > 0 && stored.every((value) => isEncrypted(value));
}

function withoutTerminalSecrets(settings: Record<string, unknown>): Record<string, unknown> {
  const config = settings.config as Record<string, unknown> | undefined;
  if (!config || !('terminalCredentials' in config)) return settings;

  const credentials = config.terminalCredentials as Record<string, unknown> | null | undefined;
  const { terminalCredentials: _omitted, ...rest } = config;

  return {
    ...settings,
    config: {
      ...rest,
      terminalCredentialsConfigured: Boolean(
        credentials && Object.values(credentials).some((value) => value)
      ),
      /**
       * Whether the configured key is a live one or a sandbox one.
       *
       * A shop that believes it is live while in a sandbox takes no money at
       * all; the reverse charges real cards during training. Both are quiet
       * failures, and the key prefix is the only thing that knows the answer —
       * so it is surfaced even though the key itself never is.
       */
      terminalKeyMode: describeKeyMode(credentials),
      /** Whether stored credentials are protected at rest on this install. */
      terminalCredentialsEncrypted: credentialsEncrypted(credentials),
    },
  };
}

/** Terminal keys and email/SMS provider secrets never go back to the browser. */
function withoutSecrets(settings: Record<string, unknown>): Record<string, unknown> {
  const base = withoutTerminalSecrets(settings);
  return base.providers ? { ...base, providers: redactProviderSecrets(base.providers) } : base;
}

router.get('/settings', requirePermission('settings', 'read'), async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const adapter = db.getAdapter();
    const settings = await adapter.getSettings();
    // The payment types the register offers ride along so they are cached for offline use with the rest.
    const tenderTypes = (await adapter.listTenderTypes()).filter((type) => type.enabled);

    res.json({
      success: true,
      data: {
        ...(settings
          ? withoutSecrets(settings as Record<string, unknown>)
          : {
              taxRateDefault: 0,
              storeName: 'StewardPOS',
              storeEmail: '',
              storePhone: '',
              timezone: 'UTC',
            }),
        tenderTypes,
      },
    });
  } catch (error) {
    next(error);
  }
});

/**
 * PUT /api/admin/settings
 * Update settings
 */
/**
 * Carry existing terminal credentials through an update that omits them.
 *
 * Consequence of {@link withoutSecrets}: the settings form never receives the
 * stored keys, so it cannot send them back. `config` is replaced wholesale on
 * write, which without this would mean every save of an unrelated setting - the
 * store's phone number - silently wiped the payment credentials and took card
 * payments offline.
 *
 * Sending a non-empty `terminalCredentials` still overwrites, which is how a key
 * gets rotated. Omitting it, or sending an empty object, means "leave as is".
 */
/**
 * Refuse an unrestricted live key.
 *
 * Stripe's own guidance is to use a restricted key (`rk_live_`) in live mode
 * rather than the account secret, and when the key belongs to somebody else and
 * sits in a database we operate, that stops being guidance. An `sk_live_` can
 * charge cards, refund to destinations of its holder's choosing, read customer
 * records and change where payouts land; an `rk_live_` scoped to what this
 * integration needs can do none of that if it leaks.
 *
 * Test keys are left alone. The risk is the point, and forcing a restricted key
 * during setup buys nothing but friction.
 *
 * Checked at save rather than at boot, so an install already holding such a key
 * keeps working and meets this the next time somebody rotates it — which is the
 * right moment to fix it, not mid-service.
 */
function rejectUnrestrictedLiveKeys(credentials: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(credentials)) {
    if (typeof value === 'string' && value.startsWith('sk_live_')) {
      throw new ValidationError(
        `${name} is an unrestricted live secret key. Create a restricted key (rk_live_…) in the ` +
          'Stripe dashboard with write access to Payment Intents, Refunds and Terminal, and read ' +
          'access to Charges, then paste that instead.'
      );
    }
  }
}

async function preserveSecrets(
  incoming: Record<string, unknown>,
  adapter: ReturnType<typeof db.getAdapter>
): Promise<Record<string, unknown>> {
  const config = incoming.config as Record<string, unknown> | undefined;
  if (!config) return incoming;

  const submitted = config.terminalCredentials as Record<string, unknown> | undefined;
  const hasNewCredentials = Boolean(submitted && Object.values(submitted).some((value) => value));
  if (hasNewCredentials) {
    rejectUnrestrictedLiveKeys(submitted as Record<string, unknown>);
    // Encrypted on the way in, so the key and the ciphertext never share a
    // resting place: the key is in the environment, the ciphertext in the
    // database, and a dump of one is not enough to use the other.
    return {
      ...incoming,
      config: {
        ...config,
        terminalCredentials: encryptCredentials(submitted as Record<string, unknown>),
      },
    };
  }

  const existing = (await adapter.getSettings()) as Record<string, unknown> | null;
  const storedConfig = existing?.config as Record<string, unknown> | undefined;
  const stored = storedConfig?.terminalCredentials;

  if (!stored) {
    // Nothing to carry over; drop the empty placeholder rather than storing it.
    const { terminalCredentials: _unset, ...rest } = config;
    return { ...incoming, config: rest };
  }

  return { ...incoming, config: { ...config, terminalCredentials: stored } };
}

/** Hosted: refuse an own-SMTP host that is loopback, private, link-local or unspecified. Re-checked at every send. */
async function assertHostedSmtpHost(providers: Record<string, unknown>): Promise<void> {
  if (!isHosted()) return;
  const entry = providers.email as { provider?: unknown; credentials?: Record<string, unknown> } | undefined;
  if (entry?.provider !== 'smtp') return;
  const host = decryptCredentials(entry.credentials ?? {}).host;
  if (typeof host === 'string' && host && !(await isPublicSmtpHost(host))) throw new ValidationError(SMTP_HOST_REFUSED);
}

/** Encrypt `providers[key].credentials` on the way in; values already encrypted are kept. */
function encryptProviderSecrets(providers: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(providers)) {
    const credentials = (entry as { credentials?: unknown } | null)?.credentials;
    if (!credentials || typeof credentials !== 'object') {
      out[key] = entry;
      continue;
    }
    const fresh = Object.fromEntries(
      Object.entries(credentials as Record<string, unknown>).filter(
        ([, v]) => !(typeof v === 'string' && isEncrypted(v))
      )
    );
    const kept = Object.fromEntries(
      Object.entries(credentials as Record<string, unknown>).filter(
        ([, v]) => typeof v === 'string' && isEncrypted(v)
      )
    );
    out[key] = { ...(entry as Record<string, unknown>), credentials: { ...kept, ...encryptCredentials(fresh) } };
  }
  return out;
}

router.put('/settings', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const settingsData = updateSettingsSchema.parse(req.body);
    const adapter = db.getAdapter();
    const before = await adapter.getSettings();
    if (settingsData.providers) {
      const kept = keepStoredProviderSecrets(settingsData.providers, (before as { providers?: unknown } | null)?.providers);
      await assertHostedSmtpHost(kept);
      settingsData.providers = encryptProviderSecrets(kept);
    }
    const settings = await adapter.updateSettings(
      await preserveSecrets(settingsData as Record<string, unknown>, adapter)
    );

    logger.info('Settings updated');
    await audit(req, {
      action: 'update',
      entity: 'settings',
      entityId: currentOrgId(),
      before,
      after: settings,
    });

    res.json({
      success: true,
      data: withoutSecrets(settings as Record<string, unknown>),
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

// ===== Email =====

/** GET /api/admin/mail-status - whether this is a hosted org and which add-ons the console says it has. */
router.get('/mail-status', requirePermission('settings', 'read'), async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const orgId = currentOrgId();
    const [email, sms] = await Promise.all([hasAddon(orgId, 'email'), hasAddon(orgId, 'sms')]);
    res.json({ success: true, data: { hosted: isHosted(), addons: { email, sms } } });
  } catch (error) {
    next(error);
  }
});

const emailTestSchema = z.object({ to: z.string().email() });

/** POST /api/admin/email/test - sends through the configured provider and reports the real outcome. */
router.post('/email/test', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { to } = emailTestSchema.parse(req.body);
    const result = await sendEmail({
      to,
      subject: 'StewardPOS test email',
      text: 'This is a test message from StewardPOS. If you can read it, email is working.',
      template: 'test',
    });
    await audit(req, {
      action: 'email_test',
      entity: 'settings',
      entityId: currentOrgId(),
      after: { to, status: result.status },
    });
    const { publicDetail, ...rest } = result;
    res.json({ success: true, data: { ...rest, detail: publicDetail ?? rest.detail } });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

const templateParamsSchema = z.object({
  key: z.enum(Object.keys(TEMPLATE_KEYS) as [string, ...string[]]),
  channel: z.enum(['email', 'sms']),
});
const templateBodySchema = z.object({
  subject: z.string().max(255),
  body: z.string().min(1).max(10000),
  enabled: z.boolean(),
});

function forwardError(error: unknown, next: NextFunction): void {
  next(error instanceof z.ZodError ? new ValidationError(error.issues[0].message) : error);
}

/** GET /api/admin/templates - every key and channel, stored or default, with its variables. */
router.get('/templates', requirePermission('settings', 'read'), async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = [];
    for (const key of Object.keys(TEMPLATE_KEYS)) {
      for (const channel of ['email', 'sms'] as const) {
        data.push({ ...(await getTemplate(key, channel)), vars: defFor(key, channel).vars });
      }
    }
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

/** PUT /api/admin/templates/:key/:channel */
router.put('/templates/:key/:channel', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { key, channel } = templateParamsSchema.parse(req.params);
    const body = templateBodySchema.parse(req.body);
    await db.getAdapter().upsertMessageTemplate({ key, channel, ...body });
    await audit(req, { action: 'update', entity: 'settings', entityId: `template:${key}:${channel}`, after: body });
    res.json({ success: true, data: { key, channel, ...body } });
  } catch (error) {
    forwardError(error, next);
  }
});

/** POST /api/admin/templates/:key/:channel/preview - renders the draft with sample data; sends nothing. */
router.post('/templates/:key/:channel/preview', requirePermission('settings', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { key, channel } = templateParamsSchema.parse(req.params);
    const { subject, body } = templateBodySchema.pick({ subject: true, body: true }).parse(req.body);
    res.json({ success: true, data: renderParts(channel, subject, body, defFor(key, channel).sample) });
  } catch (error) {
    forwardError(error, next);
  }
});

// ===== SMS =====

const smsTestSchema = z.object({ to: phoneSchema });

/** POST /api/admin/sms/test - the number must not have opted out; the result is the real outcome. */
router.post('/sms/test', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { to } = smsTestSchema.parse(req.body);
    const result = await sendSms(to, 'This is a test message from StewardPOS.', 'test');
    await audit(req, {
      action: 'sms_test',
      entity: 'settings',
      entityId: currentOrgId(),
      after: { to, status: result.status },
    });
    res.json({ success: true, data: result });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

const messageLogQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

/** GET /api/admin/messages - the delivery log, newest first. */
router.get('/messages', requirePermission('settings', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { limit, offset } = messageLogQuerySchema.parse(req.query);
    const data = await db.getAdapter().getMessageLogs(limit, offset);
    res.json({ success: true, data });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

// ===== Audit Logs =====

/**
 * The audit trail's filters.
 *
 * Everything arrives as a string on the query, so the numbers are coerced here
 * and the failure is a 400. `limit` is capped rather than refused: a caller
 * asking for everything gets a page, not an error, and the server does not have
 * to hold an unbounded result set to answer.
 */
const AUDIT_LIMIT_DEFAULT = 50;
const AUDIT_LIMIT_MAX = 200;

const auditQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(AUDIT_LIMIT_MAX).default(AUDIT_LIMIT_DEFAULT),
  offset: z.coerce.number().int().min(0).default(0),
  userId: z.string().min(1).optional(),
  entity: z.string().min(1).optional(),
  action: z.string().min(1).optional(),
  /** A `YYYY-MM-DD` store day or epoch milliseconds, both ends inclusive. */
  from: z.string().optional(),
  to: z.string().optional(),
});

/**
 * GET /api/admin/audit
 *
 * Filterable by who, what, which action and when, and paginated with a real
 * total. The screen above this used to fetch the newest hundred rows and filter
 * them in the browser, which meant its search box searched one page of the log
 * while looking like it searched the log.
 */
router.get('/audit', requirePermission('settings', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = auditQuerySchema.parse(req.query);
    const query = {
      ...parsed,
      from: await parseInstantParam(parsed.from, 'from', false),
      to: await parseInstantParam(parsed.to, 'to', true),
    };

    if (query.from !== undefined && query.to !== undefined && query.from > query.to) {
      throw new ValidationError('The start of the range must not be after its end');
    }

    const { logs, total } = await db.getAdapter().getAuditLogs(query);

    res.json({
      success: true,
      data: logs,
      meta: {
        total,
        limit: query.limit,
        offset: query.offset,
        page: Math.floor(query.offset / query.limit) + 1,
        hasMore: query.offset + logs.length < total,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

// ===== Database Reset =====

/**
 * POST /api/admin/reset-database
 * Reset database - clears all data and re-seeds with default data
 */
router.post('/reset-database', authorize(['admin']), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    // Only allow admin users to reset database
    if (!req.user) {
      return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    // Check if user has admin role
    const adapter = db.getAdapter();
    const user = await adapter.getUserByEmail(req.user.email);
    if (!user || !(user as { roles?: Array<{ systemRole?: string }> }).roles?.some((r) => r.systemRole === 'admin')) {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }

    // Refuse outright in production.
    //
    // This truncates orders and order_items - a POS's sales ledger, which a shop
    // is generally obliged to keep - then runs
    // `DELETE FROM users WHERE email != 'admin@demo.local'`, removing every real
    // staff account, and finally reseeds the demo admin whose password is
    // published in this repository. On a live install one click would destroy
    // the trading history and leave a single account with known credentials.
    //
    // It is a development affordance, and it is reachable from a button in the
    // admin UI, so the gate belongs here rather than in the caller.
    if (config.nodeEnv === 'production') {
      throw new ForbiddenError('The database cannot be reset in production');
    }

    // A second, deliberate step: this is destructive and irreversible, and the
    // button sits next to ordinary inventory actions.
    if (req.body?.confirm !== 'RESET') {
      throw new ValidationError(
        'Resetting the database destroys all orders and staff accounts. Send { "confirm": "RESET" } to proceed.'
      );
    }

    // TRUNCATE needs the database owner, and a server does not keep owner credentials unless the demo
    // stack opts in. Say so up front, before anything is touched.
    if (config.database.adapter === 'postgres' && !config.database.ownerUser) {
      throw new ForbiddenError(
        'This server has no database owner credentials, so it cannot reset the database. ' +
          'Set DEMO_KEEP_OWNER_CREDENTIALS=true on a demo stack to allow it.'
      );
    }

    // The reset truncates every org's rows but reseeds only the default one, so on a shared database it
    // would wipe other organizations. It is a single-shop demo affordance.
    if ((await listOrgIds(adapter)).length > 1) {
      throw new ConflictError(
        'This database holds more than one organization, and a reset would erase all of them. ' +
          'Reset is only available on a single-organization install.'
      );
    }

    logger.warn(`Database reset initiated by ${req.user.email}`);

    // Initialize seeder (it initializes itself in constructor)
    const seeder = new Seeder();

    // Clear existing data (in reverse order of dependencies)
    const adapterType = config.database.adapter as 'postgres' | 'sqlite';

    if (adapterType === 'postgres') {
      try {
        await resetDemoData();
      } catch (error) {
        await seeder.close();
        throw error;
      }
    } else if (adapterType === 'sqlite') {
      const sqliteDb = (adapter as any).db;
      sqliteDb.exec(`
        DELETE FROM time_entry_edits;
        DELETE FROM time_breaks;
        DELETE FROM time_entries;
        DELETE FROM membership_credit_ledger;
        DELETE FROM membership_benefit_usage;
        DELETE FROM subscription_renewals;
        DELETE FROM subscriptions;
        DELETE FROM membership_plans;
        DELETE FROM invoice_payments;
        DELETE FROM invoice_lines;
        DELETE FROM invoices;
        DELETE FROM invoice_counters;
        DELETE FROM loyalty_transactions;
        DELETE FROM customer_loyalty;
        DELETE FROM purchase_order_lines;
        DELETE FROM purchase_orders;
        DELETE FROM vendors;
        DELETE FROM po_counters;
        DELETE FROM gift_card_ledger;
        DELETE FROM gift_cards;
        DELETE FROM display_states;
        DELETE FROM customer_displays;
        DELETE FROM order_items;
        DELETE FROM orders;
        DELETE FROM product_variants;
        DELETE FROM products;
        DELETE FROM user_roles WHERE user_id NOT IN (SELECT id FROM users WHERE email = 'admin@demo.local');
      `);
    }

    // Forced: this has just emptied the tables on purpose, and the retained
    // demo administrator would otherwise make the database look "not empty".
    // The production refusal inside the seeder still applies, as does the one
    // at the top of this route.
    try {
      await seeder.seed(true);
    } finally {
      await seeder.close();
    }
    // Their tokens are gone with the rows; end any stream still open on this instance.
    closeAllDisplays();

    logger.info('Database reset completed successfully');

    res.json({
      success: true,
      message: 'Database reset successfully. Fresh inventory loaded.',
    });
  } catch (error) {
    logger.error('Database reset failed:', error);
    next(error);
  }
});

export default router;
