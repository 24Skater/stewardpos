import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { NotFoundError, ValidationError } from '../../utils/errors';
import db from '../../services/database';
import { audit } from '../../services/audit';
import { qboRouter } from './accountingQbo';
import { buildJournal, journalToCsv, mergeUnmapped, JOURNAL_SOURCE_KINDS } from '../../services/journal';
import { JOURNAL_FORMATS } from '../../services/journalFormats';
import type { JournalFormat } from '../../services/journalFormats';

const router = Router();
router.use(authenticate);
router.use('/qbo', qboRouter);

/**
 * The accounting journal, mounted at /api/admin/accounting. Reading is `reports:read`; changing which
 * account a source posts to is `settings:write`.
 *
 * GET    /mappings                  every source -> account mapping
 * PUT    /mappings                  { sourceKind, sourceId | null, accountRef } set or change one
 * DELETE /mappings/:id
 * GET    /summary?from&to           balanced journal per day plus sources with no account (dates YYYY-MM-DD)
 * GET    /journal.csv?from&to       the same journal as CSV; at most 366 days
 * GET    /journal.:format?from&to   qbo (QuickBooks Online CSV), iif (QuickBooks Desktop) or xero (Xero CSV)
 */

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');
const rangeSchema = z.object({ from: dateOnly, to: dateOnly });
/** `?campaigns=1` adds the campaign column (QuickBooks class, Xero tracking category) to a journal file. */
const exportRangeSchema = rangeSchema.extend({ campaigns: z.literal('1').optional().transform((v) => v === '1') });
const mappingSchema = z.object({
  sourceKind: z.enum(JOURNAL_SOURCE_KINDS as [string, ...string[]]),
  sourceId: z.string().trim().min(1).max(255).nullable(),
  accountRef: z.string().trim().min(1).max(255),
});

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

router.get('/mappings', requirePermission('reports', 'read'), handle(async (_req, res) => {
  res.json({ success: true, data: await db.getAdapter().listAccountMappings() });
}));

router.put('/mappings', requirePermission('settings', 'write'), handle(async (req, res) => {
  const input = parse(mappingSchema, req.body);
  const mapping = await db.getAdapter().setAccountMapping(input.sourceKind, input.sourceId, input.accountRef);
  await audit(req, { action: 'update', entity: 'account_mapping', entityId: mapping.id, after: input });
  res.json({ success: true, data: mapping });
}));

router.delete('/mappings/:id', requirePermission('settings', 'write'), handle(async (req, res) => {
  const id = parse(z.string().uuid(), req.params.id);
  if (!(await db.getAdapter().deleteAccountMapping(id))) throw new NotFoundError('Account mapping');
  await audit(req, { action: 'delete', entity: 'account_mapping', entityId: id });
  res.json({ success: true, data: null });
}));

router.get('/summary', requirePermission('reports', 'read'), handle(async (req, res) => {
  const { from, to } = parse(rangeSchema, req.query);
  const days = await buildJournal(from, to);
  res.json({ success: true, data: { days, unmapped: mergeUnmapped(days) } });
}));

router.get('/journal.csv', requirePermission('reports', 'read'), handle(async (req, res) => {
  const { from, to, campaigns } = parse(exportRangeSchema, req.query);
  const csv = journalToCsv(await buildJournal(from, to, campaigns), campaigns);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="journal-${from}-to-${to}.csv"`);
  res.send(csv);
}));

router.get('/journal.:format', requirePermission('reports', 'read'), handle(async (req, res) => {
  const format = String(req.params.format);
  if (!Object.hasOwn(JOURNAL_FORMATS, format)) throw new NotFoundError('Journal format');
  const spec = JOURNAL_FORMATS[format as JournalFormat];
  const { from, to, campaigns } = parse(exportRangeSchema, req.query);
  const body = spec.serialize(await buildJournal(from, to, campaigns), campaigns);
  res.setHeader('Content-Type', spec.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="journal-${format}-${from}-to-${to}.${spec.extension}"`);
  res.send(body);
}));

export default router;
