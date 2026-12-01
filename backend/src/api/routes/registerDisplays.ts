import { Router, Response, NextFunction } from 'express';
import { currentOrgId } from '../../services/orgContext';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { NotFoundError, UnprocessableEntityError } from '../../utils/errors';
import { asValidationError } from '../../utils/zod';
import db from '../../services/database';
import logger from '../../utils/logger';
import { audit } from '../../services/audit';
import { displayView, issueDisplayPairingCode } from '../../services/customerDisplays';
import { dropDisplay } from '../../services/displayHub';

/**
 * Admin side of customer displays: pair one to a register, switch it between read-only and touch,
 * revoke it. Mounted on `/api/registers` ahead of the register router; every route needs a session.
 */
const router = Router();
router.use('/:id/displays', authenticate);

const createSchema = z.object({ isTouch: z.boolean().default(false) });
const updateSchema = z.object({ isTouch: z.boolean() });

async function registerInOrg(req: AuthRequest): Promise<void> {
  const register = await db.getAdapter().getRegisterById(req.params.id);
  if (!register || String(register.orgId) !== currentOrgId()) throw new NotFoundError('Register');
}

/** The display must belong to the register in the URL, or it is not found. */
async function displayOf(req: AuthRequest) {
  const row = await db.getAdapter().getCustomerDisplayById(req.params.displayId);
  if (!row || row.revokedAt != null || String(row.registerId) !== req.params.id) throw new NotFoundError('Display');
  return row;
}

router.get('/:id/displays', requirePermission('registers', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await registerInOrg(req);
    const rows = await db.getAdapter().listCustomerDisplays(req.params.id);
    res.json({ success: true, data: rows.map(displayView) });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/displays', requirePermission('registers', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { isTouch } = createSchema.parse(req.body ?? {});
    await registerInOrg(req);
    const result = await issueDisplayPairingCode(db.getAdapter(), req.params.id, { isTouch, userId: req.user?.id ?? null });
    if (result === 'not_found') throw new NotFoundError('Register');
    if (result === 'retired') throw new UnprocessableEntityError('A retired register cannot have a display');

    logger.info(`Display pairing code issued for register ${req.params.id}`);
    await audit(req, {
      action: 'create',
      entity: 'customer_display',
      entityId: String(result.display.id),
      after: { registerId: req.params.id, isTouch, expiresAt: result.expiresAt },
    });
    res.status(201).json({
      success: true,
      data: { display: displayView(result.display), code: result.code, formattedCode: result.formattedCode, expiresAt: result.expiresAt },
      message: 'Enter this code on the display now. It will not be shown again.',
    });
  } catch (error) {
    next(asValidationError(error));
  }
});

router.patch('/:id/displays/:displayId', requirePermission('registers', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { isTouch } = updateSchema.parse(req.body);
    await registerInOrg(req);
    const before = await displayOf(req);
    const updated = await db.getAdapter().setCustomerDisplayTouch(String(before.id), isTouch);
    if (!updated) throw new NotFoundError('Display');

    await audit(req, {
      action: 'update',
      entity: 'customer_display',
      entityId: String(before.id),
      before: { isTouch: before.isTouch },
      after: { isTouch },
    });
    res.json({ success: true, data: displayView(updated) });
  } catch (error) {
    next(asValidationError(error));
  }
});

router.post('/:id/displays/:displayId/revoke', requirePermission('registers', 'delete'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await registerInOrg(req);
    const before = await displayOf(req);
    await db.getAdapter().revokeCustomerDisplay(String(before.id), req.user?.id ?? null);
    // Open streams end now; a request that raced this is refused by the revoked row on its next token check.
    dropDisplay(String(before.id));

    await audit(req, {
      action: 'delete',
      entity: 'customer_display',
      entityId: String(before.id),
      before: { registerId: before.registerId, isTouch: before.isTouch },
    });
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

export default router;
