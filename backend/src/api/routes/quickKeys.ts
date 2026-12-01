import { Router, Response, NextFunction } from 'express';
import { currentOrgId } from '../../services/orgContext';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { resolveCallerRegister } from '../middleware/registerContext';
import { ValidationError, NotFoundError } from '../../utils/errors';
import db from '../../services/database';
import { audit, SINGLETON_ENTITY_ID } from '../../services/audit';

/**
 * The favorites grid. `registerId` null is the store-wide grid; a register that
 * has keys of its own uses those instead of the store-wide ones.
 */
const router = Router();
router.use(authenticate);

const MAX_QUICK_KEYS = 60;

const saveSchema = z.object({
  registerId: z.string().min(1).nullable().default(null),
  productIds: z
    .array(z.string().min(1))
    .max(MAX_QUICK_KEYS)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'A product can appear on the grid once' }),
});

/** GET /api/quick-keys/effective - the grid for the calling register. */
router.get('/effective', requirePermission('inventory', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const register = await resolveCallerRegister(req);
    const own = await db.getAdapter().listQuickKeys(register.id);
    const keys = own.length > 0 ? own : await db.getAdapter().listQuickKeys(null);
    res.json({ success: true, data: keys });
  } catch (error) {
    next(error);
  }
});

/** GET /api/quick-keys?registerId= - exactly one grid, for the editor. Omit registerId for the store-wide grid. */
router.get('/', requirePermission('inventory', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const registerId = typeof req.query.registerId === 'string' && req.query.registerId ? req.query.registerId : null;
    res.json({ success: true, data: await db.getAdapter().listQuickKeys(registerId) });
  } catch (error) {
    next(error);
  }
});

/** PUT /api/quick-keys - replace one grid; array order is the grid order. */
router.put('/', requirePermission('inventory', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const parsed = saveSchema.safeParse(req.body);
    if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
    const { registerId, productIds } = parsed.data;
    const adapter = db.getAdapter();

    if (registerId) {
      const register = await adapter.getRegisterById(registerId);
      if (!register || String(register.orgId) !== currentOrgId()) throw new NotFoundError('Register');
    }

    const before = await adapter.listQuickKeys(registerId);
    const saved = await adapter.replaceQuickKeys(registerId, productIds);
    await audit(req, {
      action: 'update',
      entity: 'quick_keys',
      entityId: registerId ?? SINGLETON_ENTITY_ID,
      before: before.map((k) => k.productId),
      after: saved.map((k) => k.productId),
    });
    res.json({ success: true, data: saved });
  } catch (error) {
    next(error);
  }
});

export default router;
