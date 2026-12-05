import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { ValidationError, NotFoundError } from '../../utils/errors';
import { partialUpdate } from '../../utils/zod';
import db from '../../services/database';
import { audit } from '../../services/audit';

/**
 * Modifier groups and options, and which products sell them.
 *
 * Option prices are dollars on the wire like every other price here; the
 * adapters store cents. The register only ever sends option ids when selling:
 * the price, name and rules are read back from these tables when the cart is
 * priced.
 */
const router = Router();
router.use(authenticate);

const MAX_DELTA_DOLLARS = 10000;
const CENT = 100;
const name = z.string().trim().min(1).max(100);
const selections = z.number().int().min(0).max(1000);

const groupSchema = z.object({
  name,
  defaultMinSelections: selections.default(0),
  defaultMaxSelections: z.number().int().min(1).max(1000).nullable().default(null),
  defaultIsRequired: z.boolean().default(false),
});
const optionSchema = z.object({
  name,
  priceDelta: z
    .number()
    .min(-MAX_DELTA_DOLLARS)
    .max(MAX_DELTA_DOLLARS)
    .refine((v) => Math.abs(v * CENT - Math.round(v * CENT)) < 1e-6, 'Price must have at most 2 decimals')
    .default(0),
  sortOrder: z.number().int().default(0),
  isDefault: z.boolean().default(false),
  soldOut: z.boolean().default(false),
});
const bindingsSchema = z.object({
  groups: z
    .array(
      z.object({
        groupId: z.string().min(1),
        sortOrder: z.number().int().default(0),
        overrideMin: selections.nullable().default(null),
        overrideMax: z.number().int().min(1).max(1000).nullable().default(null),
        overrideIsRequired: z.boolean().nullable().default(null),
      })
    )
    .max(50),
});
const soldOutSchema = z.object({ soldOut: z.boolean() });

/** A group that wants more than it allows can never be satisfied. */
function assertRange(min: number | undefined, max: number | null | undefined): void {
  if (min !== undefined && max != null && min > max) {
    throw new ValidationError('Minimum selections cannot exceed the maximum');
  }
}

type Handler = (req: AuthRequest, res: Response) => Promise<void>;

function handle(fn: Handler) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      await fn(req, res);
    } catch (error) {
      next(error instanceof z.ZodError ? new ValidationError(error.issues[0].message) : error);
    }
  };
}

const read = requirePermission('inventory', 'read');
const write = requirePermission('inventory', 'write');

router.get('/groups', read, handle(async (_req, res) => {
  res.json({ success: true, data: await db.getAdapter().listModifierGroups() });
}));

router.post('/groups', write, handle(async (req, res) => {
  const input = groupSchema.parse(req.body);
  assertRange(input.defaultMinSelections, input.defaultMaxSelections);
  const created = await db.getAdapter().createModifierGroup(input);
  await audit(req, { action: 'create', entity: 'modifier_group', entityId: created.id, after: created });
  res.status(201).json({ success: true, data: created });
}));

router.put('/groups/:id', write, handle(async (req, res) => {
  const patch = partialUpdate(groupSchema).parse(req.body);
  // shortcut: a patch is only checked against itself, not the stored half, so
  // lowering the max below a stored min is caught at sale time, not here.
  assertRange(patch.defaultMinSelections, patch.defaultMaxSelections);
  const updated = await db.getAdapter().updateModifierGroup(String(req.params.id), patch);
  if (!updated) throw new NotFoundError('Modifier group not found');
  await audit(req, { action: 'update', entity: 'modifier_group', entityId: updated.id, after: updated });
  res.json({ success: true, data: updated });
}));

router.delete('/groups/:id', write, handle(async (req, res) => {
  const id = String(req.params.id);
  if (!(await db.getAdapter().deleteModifierGroup(id))) throw new NotFoundError('Modifier group not found');
  await audit(req, { action: 'delete', entity: 'modifier_group', entityId: id });
  res.json({ success: true });
}));

router.post('/groups/:id/options', write, handle(async (req, res) => {
  const created = await db.getAdapter().createModifierOption(String(req.params.id), optionSchema.parse(req.body));
  if (!created) throw new NotFoundError('Modifier group not found');
  await audit(req, { action: 'create', entity: 'modifier_option', entityId: created.id, after: created });
  res.status(201).json({ success: true, data: created });
}));

router.put('/options/:id', write, handle(async (req, res) => {
  const updated = await db.getAdapter().updateModifierOption(String(req.params.id), partialUpdate(optionSchema).parse(req.body));
  if (!updated) throw new NotFoundError('Modifier option not found');
  await audit(req, { action: 'update', entity: 'modifier_option', entityId: updated.id, after: updated });
  res.json({ success: true, data: updated });
}));

router.delete('/options/:id', write, handle(async (req, res) => {
  const id = String(req.params.id);
  if (!(await db.getAdapter().deleteModifierOption(id))) throw new NotFoundError('Modifier option not found');
  await audit(req, { action: 'delete', entity: 'modifier_option', entityId: id });
  res.json({ success: true });
}));

router.get('/products/:productId/groups', read, handle(async (req, res) => {
  res.json({ success: true, data: await db.getAdapter().listProductModifierGroups(String(req.params.productId)) });
}));

router.put('/products/:productId/groups', write, handle(async (req, res) => {
  const productId = String(req.params.productId);
  const { groups } = bindingsSchema.parse(req.body);
  groups.forEach((g) => assertRange(g.overrideMin ?? undefined, g.overrideMax));
  const saved = await db.getAdapter().setProductModifierGroups(productId, groups);
  await audit(req, { action: 'update', entity: 'product', entityId: productId, after: { modifierGroups: saved } });
  res.json({ success: true, data: saved });
}));

router.put('/products/:productId/sold-out', write, handle(async (req, res) => {
  const productId = String(req.params.productId);
  const { soldOut } = soldOutSchema.parse(req.body);
  if (!(await db.getAdapter().setProductSoldOut(productId, soldOut))) throw new NotFoundError('Product not found');
  await audit(req, { action: 'update', entity: 'product', entityId: productId, after: { soldOut } });
  res.json({ success: true, data: { soldOut } });
}));

export default router;
