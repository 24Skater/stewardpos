import { Router, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { ValidationError, NotFoundError } from '../../utils/errors';
import { partialUpdate } from '../../utils/zod';
import db from '../../services/database';
import { currentOrgId } from '../../services/orgContext';
import { audit } from '../../services/audit';
import { EVENT_CATALOG } from '../../services/outbox';
import { encryptSecret } from '../../services/credentialCrypto';
import { assertSafeWebhookUrl, readAllowlist, SsrfError } from '../../services/ssrfGuard';
import { isHosted } from '../../services/platform/domain';
import { isInsecureContactEndpoint } from '../../services/webhookDelivery';

/**
 * Webhook subscription admin. Secrets are returned once, on create and rotate,
 * and never again; only the encrypted form is stored.
 */
const router = Router();
router.use(authenticate);

const OLD_SECRET_GRACE_MS = 24 * 60 * 60 * 1000;
const DELIVERY_LIST_LIMIT = 200;
const DELIVERY_STATUSES = ['pending', 'delivered', 'failed', 'dead'] as const;

const eventTypes = Object.keys(EVENT_CATALOG) as [string, ...string[]];
const createSchema = z.object({
  url: z.string().url().max(2048),
  events: z.array(z.enum(eventTypes)).min(1),
  includeCustomerContact: z.boolean().default(true),
});
const updateSchema = partialUpdate(createSchema.extend({ active: z.boolean() }));

const HTTP_CONTACT_WARNING =
  'This endpoint uses http, so customer email and phone travel unencrypted. Use https, or turn off customer contact data.';

/**
 * Customer contact data over plain http: refused when hosted, a warning otherwise.
 * Returns the warning to send back, if any.
 */
function checkContactTransport(url: string, includeCustomerContact: boolean): string | undefined {
  if (!isInsecureContactEndpoint(url, includeCustomerContact)) return undefined;
  if (isHosted()) {
    throw new ValidationError('An endpoint that receives customer contact data must use https. Use an https URL or turn off customer contact data.');
  }
  return HTTP_CONTACT_WARNING;
}

function newSecret(): string {
  return `whsec_${crypto.randomBytes(32).toString('base64url')}`;
}

/** Turns a guard refusal into a 400; everything else passes through. */
async function checkUrl(url: string): Promise<void> {
  const allowlist = readAllowlist(await db.getAdapter().getSettings());
  try {
    await assertSafeWebhookUrl(url, allowlist);
  } catch (error) {
    if (error instanceof SsrfError) throw new ValidationError(error.message);
    throw error;
  }
}

/** The transport check for an update, against the url and contact setting the subscription will have afterwards. */
async function checkPatchTransport(
  id: string,
  patch: { url?: string; includeCustomerContact?: boolean }
): Promise<string | undefined> {
  if (patch.url === undefined && patch.includeCustomerContact === undefined) return undefined;
  const current = (await db.getAdapter().listWebhookSubscriptions()).find((s) => s.id === id);
  if (!current) return undefined; // the update then answers 404
  return checkContactTransport(patch.url ?? current.url, patch.includeCustomerContact ?? current.includeCustomerContact);
}

function fail(error: unknown, next: NextFunction): void {
  next(error instanceof z.ZodError ? new ValidationError(error.issues[0].message) : error);
}

router.get('/', requirePermission('settings', 'read'), async (_req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await db.getAdapter().listWebhookSubscriptions() });
  } catch (error) {
    next(error);
  }
});

/** The URLs this org gives each provider to call (paths; the screen adds the origin). */
router.get('/inbound-urls', requirePermission('settings', 'read'), (_req: AuthRequest, res: Response) => {
  const base = `/api/webhooks/${currentOrgId()}`;
  res.json({ success: true, data: { stripe: `${base}/stripe`, twilio: `${base}/twilio` } });
});

router.get('/deliveries', requirePermission('settings', 'read'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const status = z.enum(DELIVERY_STATUSES).optional().parse(req.query.status || undefined);
    res.json({ success: true, data: await db.getAdapter().listWebhookDeliveries(status, DELIVERY_LIST_LIMIT) });
  } catch (error) {
    fail(error, next);
  }
});

router.post('/deliveries/:id/redeliver', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    if (!(await db.getAdapter().redeliverWebhook(id))) throw new NotFoundError('Delivery not found');
    await audit(req, { action: 'update', entity: 'webhook_subscription', entityId: id, after: { redelivered: true } });
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

router.post('/', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const data = createSchema.parse(req.body);
    const warning = checkContactTransport(data.url, data.includeCustomerContact);
    await checkUrl(data.url);
    const secret = newSecret();
    const created = await db
      .getAdapter()
      .createWebhookSubscription(data.url, encryptSecret(secret), data.events, data.includeCustomerContact);
    await audit(req, { action: 'create', entity: 'webhook_subscription', entityId: created.id, after: created });
    res.status(201).json({ success: true, data: { ...created, secret, ...(warning ? { warning } : {}) } });
  } catch (error) {
    fail(error, next);
  }
});

router.put('/:id', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const patch = updateSchema.parse(req.body);
    const warning = await checkPatchTransport(String(req.params.id), patch);
    if (patch.url) await checkUrl(patch.url);
    const updated = await db.getAdapter().updateWebhookSubscription(String(req.params.id), patch);
    if (!updated) throw new NotFoundError('Webhook subscription not found');
    await audit(req, { action: 'update', entity: 'webhook_subscription', entityId: updated.id, after: updated });
    res.json({ success: true, data: { ...updated, ...(warning ? { warning } : {}) } });
  } catch (error) {
    fail(error, next);
  }
});

router.delete('/:id', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id);
    if (!(await db.getAdapter().deleteWebhookSubscription(id))) throw new NotFoundError('Webhook subscription not found');
    await audit(req, { action: 'delete', entity: 'webhook_subscription', entityId: id });
    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

router.post('/:id/rotate-secret', requirePermission('settings', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const secret = newSecret();
    const rotated = await db
      .getAdapter()
      .rotateWebhookSecret(String(req.params.id), encryptSecret(secret), Date.now() + OLD_SECRET_GRACE_MS);
    if (!rotated) throw new NotFoundError('Webhook subscription not found');
    await audit(req, { action: 'update', entity: 'webhook_subscription', entityId: rotated.id, after: { rotated: true } });
    res.json({ success: true, data: { ...rotated, secret } });
  } catch (error) {
    next(error);
  }
});

export default router;
