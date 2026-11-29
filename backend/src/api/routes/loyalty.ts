import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors';
import db from '../../services/database';
import { audit } from '../../services/audit';
import { currentLoyalty } from '../../loyalty';

const router = Router();
router.use(authenticate);

/**
 * Loyalty. Looking a customer up is the cashier's (`customers.read`); setting the program's rates is
 * the manager's (`discounts.write`, like every other way of giving value away). Spending points
 * happens at checkout through `loyalty` on `POST /api/orders`, never here, so the server prices it.
 */

const programSchema = z
  .object({
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(500).nullable().optional(),
    pointsPerDollar: z.number().min(0).max(1000),
    pointsRedemptionRate: z.number().positive().max(100000),
    minPointsRedemption: z.number().int().min(1).max(1000000),
    tiers: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(50),
          minPoints: z.number().int().min(0),
          multiplier: z.number().min(0).max(100),
        })
      )
      .max(10)
      .default([]),
  })
  .strict();

const externalIdSchema = z.object({ externalId: z.string().trim().min(1).max(255).nullable() }).strict();

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  return parsed.data;
}

/** The program, or null when none is set up; `mode` says which provider the store has chosen. */
router.get('/program', requirePermission('customers', 'read'), async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const port = await currentLoyalty();
    res.json({ success: true, data: { mode: port.mode, program: await db.getAdapter().getLoyaltyProgram() } });
  } catch (error) {
    next(error);
  }
});

router.put('/program', requirePermission('discounts', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const input = parse(programSchema, req.body);
    const adapter = db.getAdapter();
    const before = await adapter.getLoyaltyProgram();
    const program = await adapter.saveLoyaltyProgram(input);
    await audit(req, { action: before ? 'update' : 'create', entity: 'loyalty_program', entityId: program.id, before, after: program });
    res.json({ success: true, data: program });
  } catch (error) {
    next(error);
  }
});

router.get('/customers/:id', requirePermission('customers', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!(await db.getAdapter().getCustomerById(req.params.id))) throw new NotFoundError('Customer');
    res.json({ success: true, data: await (await currentLoyalty()).lookup(req.params.id) });
  } catch (error) {
    next(error);
  }
});

/** Only for stores on the external provider: the id is stored, not interpreted. */
router.put('/customers/:id/external-id', requirePermission('customers', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { externalId } = parse(externalIdSchema, req.body);
    if ((await currentLoyalty()).mode !== 'external') {
      throw new ConflictError('Loyalty is not set to an external provider', 'LOYALTY_NOT_EXTERNAL');
    }
    if (!(await db.getAdapter().setExternalLoyaltyId(req.params.id, externalId))) throw new NotFoundError('Customer');
    await audit(req, { action: 'update', entity: 'customer', entityId: req.params.id, after: { externalLoyaltyId: externalId } });
    res.json({ success: true, data: { externalId } });
  } catch (error) {
    next(error);
  }
});

export default router;
