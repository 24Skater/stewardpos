import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { ConflictError, NotFoundError, ValidationError } from '../../utils/errors';
import { partialUpdate } from '../../utils/zod';
import db from '../../services/database';
import { audit } from '../../services/audit';

/**
 * The shop's own payment types (T-68), mounted at /api/tender-types.
 *
 * GET    /            every type including disabled ones, for the admin screen (`settings:read`); the register
 *                     gets the enabled ones inside GET /api/admin/settings, so they are cached offline with it
 * POST   /            add one
 * PATCH  /:id         rename, reorder, enable or disable, change the reference rule
 * DELETE /:id         only a type no sale has used; otherwise disable it
 *
 * Changing them is `settings:write`, the permission that guards the other payment settings.
 */
const router = Router();
router.use(authenticate);

const label = z.string().trim().max(40).nullable().transform((v) => v || null);
const note = z.string().trim().max(80).nullable().transform((v) => v || null);
// The built-in methods' names: the register, offline queue and reports key payments by these, so a custom type
// called "Card" would be refused offline and read as a card sale. Zelle and Other are custom types now, so allowed.
const RESERVED_NAMES = new Set(['cash', 'card', 'store credit', 'gift card', 'membership credit', 'split', 'payment']);
const typeName = z
  .string()
  .trim()
  .min(1, 'A payment type needs a name')
  .max(40)
  .refine((name) => !RESERVED_NAMES.has(name.toLowerCase().replace(/[\s_-]+/g, ' ')), 'That name is used by a built-in payment method');
const createSchema = z.object({
  name: typeName,
  enabled: z.boolean().default(true),
  referenceMode: z.enum(['none', 'optional', 'required']).default('none'),
  referenceLabel: label.default(null),
  cashierNote: note.default(null),
});
const updateSchema = partialUpdate(
  z.object({
    name: typeName,
    enabled: z.boolean(),
    sortOrder: z.number().int().min(0).max(10_000),
    referenceMode: z.enum(['none', 'optional', 'required']),
    referenceLabel: label,
    cashierNote: note,
  })
);
const idSchema = z.string().uuid();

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

router.get('/', requirePermission('settings', 'read'), handle(async (_req, res) => {
  res.json({ success: true, data: await db.getAdapter().listTenderTypes() });
}));

router.post('/', requirePermission('settings', 'write'), handle(async (req, res) => {
  const input = parse(createSchema, req.body);
  const created = await db.getAdapter().createTenderType(input);
  await audit(req, { action: 'create', entity: 'tender_type', entityId: created.id, after: created });
  res.status(201).json({ success: true, data: created });
}));

router.patch('/:id', requirePermission('settings', 'write'), handle(async (req, res) => {
  const id = parse(idSchema, req.params.id);
  const patch = parse(updateSchema, req.body);
  const adapter = db.getAdapter();
  const before = await adapter.getTenderType(id);
  const updated = before ? await adapter.updateTenderType(id, patch) : null;
  if (!before || !updated) throw new NotFoundError('Payment type');
  await audit(req, { action: 'update', entity: 'tender_type', entityId: id, before, after: updated });
  res.json({ success: true, data: updated });
}));

router.delete('/:id', requirePermission('settings', 'write'), handle(async (req, res) => {
  const id = parse(idSchema, req.params.id);
  const adapter = db.getAdapter();
  const before = await adapter.getTenderType(id);
  const result = await adapter.deleteTenderType(id);
  if (result === 'missing') throw new NotFoundError('Payment type');
  if (result === 'in_use') throw new ConflictError('A sale has used this payment type, so it can only be disabled');
  await audit(req, { action: 'delete', entity: 'tender_type', entityId: id, before });
  res.json({ success: true, data: null });
}));

export default router;
