import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { resolveCallerRegister } from '../middleware/registerContext';
import { asValidationError, partialUpdate } from '../../utils/zod';
import * as campaigns from '../../services/campaigns';

/**
 * Campaigns (fundraisers), T-70.
 *
 * GET    /api/campaigns          every campaign with its all-time figures (reports:read)
 * GET    /api/campaigns/open     what a register can tag a sale with, and this register's default (orders:write)
 * POST   /api/campaigns          add one (settings:write)
 * PATCH  /api/campaigns/:id      edit or deactivate (settings:write)
 * DELETE /api/campaigns/:id      only while no sale carries it; otherwise deactivate (settings:write)
 *
 * Goals are cents in requests; figures in responses are dollars like every report.
 */
const router = Router();
router.use(authenticate);

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');
const MAX_GOAL_CENTS = 100_000_000_00;

const campaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  startsOn: DAY.nullable().optional(),
  endsOn: DAY.nullable().optional(),
  goalCents: z.number().int().min(1).max(MAX_GOAL_CENTS).nullable().optional(),
  active: z.boolean().optional(),
  externalSource: z.string().max(50).nullable().optional(),
  externalId: z.string().max(100).nullable().optional(),
});

router.get('/', requirePermission('reports', 'read'), async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await campaigns.getCampaignFigures(null) });
  } catch (error) {
    next(error);
  }
});

router.get('/open', requirePermission('orders', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const open = await campaigns.listOpenCampaigns();
    const register = await resolveCallerRegister(req);
    const fallback = register.defaultCampaignId && open.some((c) => c.id === register.defaultCampaignId) ? register.defaultCampaignId : null;
    res.json({ success: true, data: { campaigns: open.map((c) => ({ id: c.id, name: c.name })), defaultCampaignId: fallback } });
  } catch (error) {
    next(error);
  }
});

router.post('/', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.status(201).json({ success: true, data: await campaigns.createCampaign(req, campaignSchema.parse(req.body)) });
  } catch (error) {
    next(asValidationError(error));
  }
});

router.patch('/:id', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const patch = partialUpdate(campaignSchema).parse(req.body);
    res.json({ success: true, data: await campaigns.updateCampaign(req, req.params.id, patch) });
  } catch (error) {
    next(asValidationError(error));
  }
});

router.delete('/:id', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await campaigns.deleteCampaign(req, req.params.id);
    res.json({ success: true, data: null });
  } catch (error) {
    next(error);
  }
});

export default router;
