import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { ValidationError, NotFoundError } from '../../utils/errors';
import { partialUpdate } from '../../utils/zod';
import db from '../../services/database';
import { audit } from '../../services/audit';

/**
 * Tax setup: jurisdictions, rates and classes. Rates are basis points
 * (8.25% = 825). Nothing here changes a total until pricing reads these tables.
 */
const router = Router();
router.use(authenticate);

const MAX_BPS = 10000;
const name = z.string().trim().min(1).max(100);

const jurisdictionSchema = z.object({ name });
const rateSchema = z.object({
  jurisdictionId: z.string().min(1),
  name,
  rateBps: z.number().int().min(0).max(MAX_BPS),
  active: z.boolean().default(true),
});
const classSchema = z.object({
  name,
  kind: z.enum(['taxable', 'exempt', 'rates']),
  rateIds: z.array(z.string().min(1)).default([]),
});

type Handler = (req: AuthRequest, res: Response) => Promise<void>;

/** One place for the try/catch and the Zod-to-400 translation. */
function handle(fn: Handler) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      await fn(req, res);
    } catch (error) {
      next(error instanceof z.ZodError ? new ValidationError(error.issues[0].message) : error);
    }
  };
}

const read = requirePermission('settings', 'read');
const write = requirePermission('settings', 'write');

router.get('/jurisdictions', read, handle(async (_req, res) => {
  res.json({ success: true, data: await db.getAdapter().listTaxJurisdictions() });
}));

router.post('/jurisdictions', write, handle(async (req, res) => {
  const created = await db.getAdapter().createTaxJurisdiction(jurisdictionSchema.parse(req.body).name);
  await audit(req, { action: 'create', entity: 'tax_rate', entityId: created.id, after: created });
  res.status(201).json({ success: true, data: created });
}));

router.put('/jurisdictions/:id', write, handle(async (req, res) => {
  const updated = await db.getAdapter().updateTaxJurisdiction(String(req.params.id), jurisdictionSchema.parse(req.body).name);
  if (!updated) throw new NotFoundError('Jurisdiction not found');
  await audit(req, { action: 'update', entity: 'tax_rate', entityId: updated.id, after: updated });
  res.json({ success: true, data: updated });
}));

router.delete('/jurisdictions/:id', write, handle(async (req, res) => {
  const id = String(req.params.id);
  if (!(await db.getAdapter().deleteTaxJurisdiction(id))) throw new NotFoundError('Jurisdiction not found');
  await audit(req, { action: 'delete', entity: 'tax_rate', entityId: id });
  res.json({ success: true });
}));

router.get('/rates', read, handle(async (_req, res) => {
  res.json({ success: true, data: await db.getAdapter().listTaxRates() });
}));

router.post('/rates', write, handle(async (req, res) => {
  const created = await db.getAdapter().createTaxRate(rateSchema.parse(req.body));
  await audit(req, { action: 'create', entity: 'tax_rate', entityId: created.id, after: created });
  res.status(201).json({ success: true, data: created });
}));

router.put('/rates/:id', write, handle(async (req, res) => {
  const updated = await db.getAdapter().updateTaxRate(String(req.params.id), partialUpdate(rateSchema).parse(req.body));
  if (!updated) throw new NotFoundError('Tax rate not found');
  await audit(req, { action: 'update', entity: 'tax_rate', entityId: updated.id, after: updated });
  res.json({ success: true, data: updated });
}));

router.delete('/rates/:id', write, handle(async (req, res) => {
  const id = String(req.params.id);
  if (!(await db.getAdapter().deleteTaxRate(id))) throw new NotFoundError('Tax rate not found');
  await audit(req, { action: 'delete', entity: 'tax_rate', entityId: id });
  res.json({ success: true });
}));

router.get('/classes', read, handle(async (_req, res) => {
  res.json({ success: true, data: await db.getAdapter().listTaxClasses() });
}));

router.post('/classes', write, handle(async (req, res) => {
  const created = await db.getAdapter().createTaxClass(classSchema.parse(req.body));
  await audit(req, { action: 'create', entity: 'tax_class', entityId: created.id, after: created });
  res.status(201).json({ success: true, data: created });
}));

router.put('/classes/:id', write, handle(async (req, res) => {
  const updated = await db.getAdapter().updateTaxClass(String(req.params.id), partialUpdate(classSchema).parse(req.body));
  if (!updated) throw new NotFoundError('Tax class not found');
  await audit(req, { action: 'update', entity: 'tax_class', entityId: updated.id, after: updated });
  res.json({ success: true, data: updated });
}));

router.delete('/classes/:id', write, handle(async (req, res) => {
  const id = String(req.params.id);
  if (!(await db.getAdapter().deleteTaxClass(id))) throw new NotFoundError('Tax class not found');
  await audit(req, { action: 'delete', entity: 'tax_class', entityId: id });
  res.json({ success: true });
}));

export default router;
