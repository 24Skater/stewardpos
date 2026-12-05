import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import logger from '../../utils/logger';
import { ForbiddenError, NotFoundError, ValidationError } from '../../utils/errors';
import { authenticate, AuthRequest } from '../middleware/auth';
import { mintSession } from '../../services/tillSessions';
import db from '../../services/database';
import { runWithOrg } from '../../services/orgContext';
import { findHandoffByTokenHash, listMembershipsForIdentity } from '../../services/systemDb';
import { hashInviteToken, INVITE_TOKEN_PATTERN } from '../../services/inviteToken';
import { assertHostMatchesOrg } from '../../services/platform/access';
import { isHosted } from '../../services/platform/domain';
import { createHandoff, redeemHandoff } from '../../services/orgSwitch';

const router = Router();

const INVALID_HANDOFF = 'This link is invalid or has expired';

/**
 * Switching is hosted only, and only from a password session of a linked person. A standalone install has
 * one org, and a till session (PIN, shift or register) rests on a device in this org, not on a password.
 */
function requireSwitchableSession(req: AuthRequest): string {
  const identityId = req.user?.identityId;
  if (!isHosted() || !identityId) throw new NotFoundError('Organization');
  if (req.tillSession) throw new ForbiddenError('Sign in with your password to switch organizations.');
  return identityId;
}

/**
 * GET /api/auth/orgs
 * The caller's own orgs: active memberships of this identity only, the current one marked.
 */
router.get('/orgs', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const identityId = requireSwitchableSession(req);
    const memberships = await listMembershipsForIdentity(db.getAdapter(), identityId);
    res.json({
      success: true,
      data: memberships.map((m) => ({ orgId: m.orgId, name: m.name, slug: m.slug, current: m.orgId === req.orgId })),
    });
  } catch (error) {
    next(error);
  }
});

const switchSchema = z.object({ orgId: z.string().uuid() });

/**
 * POST /api/auth/switch { orgId }
 * Returns the URL on the other org's host that carries a one-time hand-off code; the session here is
 * untouched. An org the person is not active in, or that would refuse their sign-in, is a plain 404.
 */
router.post('/switch', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const identityId = requireSwitchableSession(req);
    const { orgId } = switchSchema.parse(req.body);
    const url = orgId === req.orgId ? null : await createHandoff(identityId, orgId, req.user?.sessionVersion ?? 0);
    // Operator log only: tenants never see which other orgs a person serves (T-62 decision 4).
    logger.info(`[switch] identity ${identityId} from org ${req.orgId} to org ${orgId}: ${url ? 'issued' : 'refused'}`);
    if (!url) throw new NotFoundError('Organization');
    res.json({ success: true, data: { url } });
  } catch (error) {
    next(error instanceof z.ZodError ? new ValidationError(error.issues[0].message) : error);
  }
});

const handoffSchema = z.object({ token: z.string().regex(INVITE_TOKEN_PATTERN, INVALID_HANDOFF) });

/**
 * POST /api/auth/handoff { token }
 * No session: the code is the credential. It names its org, and the request host must be that org's host,
 * checked before the code is spent, so a code redeemed on the wrong host is refused and not burned.
 */
router.post('/handoff', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token } = handoffSchema.parse(req.body);
    const handoff = await findHandoffByTokenHash(db.getAdapter(), hashInviteToken(token));
    if (!handoff) throw new ValidationError(INVALID_HANDOFF);
    await assertHostMatchesOrg(req, handoff.orgId);

    const redeemed = await redeemHandoff(handoff.orgId, handoff.id);
    logger.info(`[handoff] org ${handoff.orgId}: ${redeemed ? `identity ${redeemed.identityId} signed in` : 'refused'}`);
    if (!redeemed) throw new ValidationError(INVALID_HANDOFF);
    const { account } = redeemed;

    await runWithOrg(handoff.orgId, async () => {
      // Neither the source nor the target org is recorded (T-62 decision 4): only that this sign-in was a hand-off.
      await db.getAdapter().createAuditLog({
        userId: String(account.id),
        action: 'update',
        entity: 'user',
        entityId: String(account.id),
        after: { reason: 'handoff_login' },
      });
      await db.getAdapter().updateUserLastLogin(String(account.id));
    });
    const session = mintSession({
      user: {
        id: String(account.id),
        email: String(account.email),
        roleIds: (account.roleIds as string[]) ?? [],
        orgId: handoff.orgId,
      },
      sessionVersion: redeemed.sessionVersion,
    });
    res.json({ success: true, data: session });
  } catch (error) {
    next(error instanceof z.ZodError ? new ValidationError(INVALID_HANDOFF) : error);
  }
});

export default router;
