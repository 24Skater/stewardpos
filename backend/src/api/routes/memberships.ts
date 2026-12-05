import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { NotFoundError, ValidationError } from '../../utils/errors';
import db from '../../services/database';
import { audit } from '../../services/audit';
import * as memberships from '../../services/memberships';
import * as cards from '../../services/membershipCards';

const router = Router();
router.use(authenticate);

/**
 * Membership plans and subscriptions, mounted at /api/admin/memberships (`services` permission).
 *
 * GET  /plans                      list plans
 * POST /plans                      create a plan
 * PUT  /plans/:id                  change a plan (a price change applies from the next renewal)
 * GET  /subscriptions              list, ?customerId= &status=
 * POST /subscriptions              enrol a customer; the first period is invoiced at once when it starts today
 * POST /subscriptions/:id/pause    stop billing; resume to continue
 * POST /subscriptions/:id/resume
 * POST /subscriptions/:id/cancel   final
 * POST /subscriptions/:id/payments pay the newest renewal invoice by hand (integer cents)
 * POST /subscriptions/:id/card/setup  start card-on-file setup; returns a Stripe client secret
 * POST /subscriptions/:id/card         { setupToken } keep the confirmed card (references only) and bill by card
 * DELETE /subscriptions/:id/card       back to manual payment
 *
 * Money in responses is dollars; requests carry cents, like invoices.
 */

const idSchema = z.string().uuid();
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');

const benefitsSchema = z
  .object({
    discountBps: z.number().int().min(1).max(10_000).optional(),
    freeItems: z.array(z.object({ productId: idSchema, perPeriod: z.number().int().min(1) })).max(50).optional(),
    prepaidCreditCents: z.number().int().min(1).optional(),
  })
  .strict();

const planFields = z.object({
  name: z.string().trim().min(1).max(255),
  priceCents: z.number().int().min(1),
  interval: z.enum(['month', 'quarter', 'year']),
  benefits: benefitsSchema,
  active: z.boolean(),
});
const planSchema = planFields.extend({ benefits: benefitsSchema.default({}), active: z.boolean().default(true) });
// Not planSchema.partial(): that would still apply the defaults and reset benefits on every edit.
const planPatchSchema = planFields.partial();

const subscriptionSchema = z.object({ customerId: idSchema, planId: idSchema, startDate: dateOnly.optional() });

const listSchema = z.object({
  customerId: idSchema.optional(),
  status: z.enum(['active', 'paused', 'cancelled', 'past_due']).optional(),
});

const paymentSchema = z.object({
  method: z.enum(['cash', 'card', 'zelle', 'other', 'custom']),
  amountCents: z.number().int().min(1).optional(),
  reference: z.string().trim().max(255).optional(),
  tenderTypeId: z.string().uuid().optional(),
});

const cardSchema = z.object({ setupToken: z.string().trim().min(1).max(255) });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  return parsed.data;
}

type Handler = (req: AuthRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    await fn(req, res);
  } catch (error) {
    next(error);
  }
};

router.get('/plans', requirePermission('services', 'read'), handle(async (_req, res) => {
  const plans = await db.getAdapter().listMembershipPlans();
  res.json({ success: true, data: plans.map(memberships.planToWire) });
}));

router.post('/plans', requirePermission('services', 'write'), handle(async (req, res) => {
  const plan = await db.getAdapter().createMembershipPlan(parse(planSchema, req.body));
  await audit(req, { action: 'create', entity: 'membership_plan', entityId: plan.id, after: { name: plan.name, priceCents: plan.priceCents, interval: plan.interval } });
  res.status(201).json({ success: true, data: memberships.planToWire(plan) });
}));

router.put('/plans/:id', requirePermission('services', 'write'), handle(async (req, res) => {
  const id = parse(idSchema, req.params.id);
  const patch = parse(planPatchSchema, req.body);
  const plan = await db.getAdapter().updateMembershipPlan(id, patch);
  if (!plan) throw new NotFoundError('Membership plan');
  await audit(req, { action: 'update', entity: 'membership_plan', entityId: id, after: patch });
  res.json({ success: true, data: memberships.planToWire(plan) });
}));

router.get('/subscriptions', requirePermission('services', 'read'), handle(async (req, res) => {
  const rows = await db.getAdapter().listSubscriptions(parse(listSchema, req.query));
  res.json({ success: true, data: rows.map(memberships.subscriptionToWire) });
}));

router.post('/subscriptions', requirePermission('services', 'write'), handle(async (req, res) => {
  const sub = await memberships.createSubscription(req, parse(subscriptionSchema, req.body));
  res.status(201).json({ success: true, data: memberships.subscriptionToWire(sub) });
}));

const transitions = {
  pause: memberships.pauseSubscription,
  resume: memberships.resumeSubscription,
  cancel: memberships.cancelSubscription,
} as const;

for (const [name, action] of Object.entries(transitions)) {
  router.post(`/subscriptions/:id/${name}`, requirePermission('services', 'write'), handle(async (req, res) => {
    const sub = await action(req, parse(idSchema, req.params.id));
    res.json({ success: true, data: memberships.subscriptionToWire(sub) });
  }));
}

router.post('/subscriptions/:id/payments', requirePermission('services', 'write'), handle(async (req, res) => {
  const sub = await memberships.payLatestInvoice(req, parse(idSchema, req.params.id), parse(paymentSchema, req.body));
  res.status(201).json({ success: true, data: memberships.subscriptionToWire(sub) });
}));

router.post('/subscriptions/:id/card/setup', requirePermission('services', 'write'), handle(async (req, res) => {
  res.json({ success: true, data: await cards.beginCardSetup(req, parse(idSchema, req.params.id)) });
}));

router.post('/subscriptions/:id/card', requirePermission('services', 'write'), handle(async (req, res) => {
  const sub = await cards.completeCardSetup(req, parse(idSchema, req.params.id), parse(cardSchema, req.body).setupToken);
  res.json({ success: true, data: memberships.subscriptionToWire(sub) });
}));

router.delete('/subscriptions/:id/card', requirePermission('services', 'write'), handle(async (req, res) => {
  const sub = await cards.removeCard(req, parse(idSchema, req.params.id));
  res.json({ success: true, data: memberships.subscriptionToWire(sub) });
}));

export default router;
