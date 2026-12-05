import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import type { AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { ValidationError } from '../../utils/errors';
import db from '../../services/database';
import { audit } from '../../services/audit';
import logger from '../../utils/logger';
import { runWithOrg } from '../../services/orgContext';
import { orgExists } from '../../services/systemDb';
import {
  AUTHORIZE_URL, QBO, QboError, QuickBooksOnline, loadConnection, saveConnection, type Http,
} from '../../accounting/QuickBooksOnline';
import { STATE_TTL_MS, newNonce, signState, verifyState } from '../../accounting/qboState';
import { suggestMappings } from '../../accounting/qboPrefill';
import { JOURNAL_SOURCE_KINDS } from '../../services/journal';

/**
 * QuickBooks Online connection, mounted under /api/admin/accounting/qbo (authenticated) with the OAuth
 * return at /api/admin/accounting/qbo/callback (the browser arrives with no Bearer token; the signed,
 * single-use `state` says which org and user began the flow).
 *
 * GET    /status        what is saved (never the secret or tokens), the redirect URI to paste into Intuit
 * PUT    /credentials   { clientId, clientSecret?, environment }; a blank secret keeps the stored one
 * POST   /connect       { authorizeUrl } to send the browser to Intuit
 * POST   /test          { ok, message }
 * GET    /accounts      the company chart of accounts
 * POST   /prefill       fills mappings that have none from the chart; returns what it set
 * DELETE /               forgets the connection
 */
const credentialsSchema = z.object({
  clientId: z.string().trim().min(1, 'Enter the client id').max(255),
  clientSecret: z.string().trim().max(255).optional(),
  environment: z.enum(['sandbox', 'production']),
});

type Handler = (req: AuthRequest, res: Response) => Promise<void>;
const handle = (fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    await fn(req as AuthRequest, res);
  } catch (error) {
    next(error);
  }
};

/** Replaceable in tests so no request leaves the process. */
export const qboClient = { http: undefined as Http | undefined };
const qbo = (): QuickBooksOnline => new QuickBooksOnline(qboClient.http);

const redirectUriOf = (req: Request): string => `${req.protocol}://${req.get('host')}/api/admin/accounting/qbo/callback`;
const screen = '/admin/accounting';

async function status(req: Request) {
  const { conn, secrets } = await loadConnection();
  return {
    redirectUri: redirectUriOf(req),
    clientId: secrets?.clientId ?? null,
    secretSaved: Boolean(secrets?.clientSecret),
    environment: conn.environment,
    connected: Boolean(conn.connectedAt && secrets?.refreshToken),
    realmId: conn.realmId,
  };
}

/** Sets a default mapping for each kind that has none, from the company's chart; returns kind to account. */
async function prefill(): Promise<Record<string, string>> {
  const adapter = db.getAdapter();
  const existing = new Set((await adapter.listAccountMappings()).filter((m) => m.sourceId === null).map((m) => m.sourceKind));
  const missing = JOURNAL_SOURCE_KINDS.filter((k) => !existing.has(k));
  const found = suggestMappings(await qbo().chartOfAccounts(), missing);
  for (const [kind, ref] of Object.entries(found)) await adapter.setAccountMapping(kind, null, ref);
  return found;
}

export const qboRouter = Router();

qboRouter.get('/status', requirePermission('reports', 'read'), handle(async (req, res) => {
  res.json({ success: true, data: await status(req) });
}));

qboRouter.put('/credentials', requirePermission('settings', 'write'), handle(async (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  const { clientId, clientSecret, environment } = parsed.data;
  const { conn, secrets } = await loadConnection();
  const secret = clientSecret || secrets?.clientSecret;
  if (!secret) throw new ValidationError('Enter the client secret');
  // New keys mean a new Intuit app: the old company link and tokens no longer apply.
  await saveConnection(
    { ...conn, environment, realmId: null, connectedAt: null, connectNonce: null, connectExpiresAt: null },
    { clientId, clientSecret: secret },
  );
  await audit(req, { action: 'update', entity: 'accounting_connection', entityId: QBO, after: { clientId, environment } });
  res.json({ success: true, data: await status(req) });
}));

qboRouter.post('/connect', requirePermission('settings', 'write'), handle(async (req, res) => {
  const { conn, secrets } = await loadConnection();
  if (!secrets) throw new ValidationError('Save the client id and secret from your Intuit app first');
  const nonce = newNonce();
  const exp = Date.now() + STATE_TTL_MS;
  await saveConnection({ ...conn, connectNonce: nonce, connectExpiresAt: exp }, secrets);
  const state = signState({ orgId: req.orgId as string, userId: (req.user as { id: string }).id, nonce, exp });
  const query = new URLSearchParams({
    client_id: secrets.clientId,
    response_type: 'code',
    scope: 'com.intuit.quickbooks.accounting',
    redirect_uri: redirectUriOf(req),
    state,
  });
  res.json({ success: true, data: { authorizeUrl: `${AUTHORIZE_URL}?${query.toString()}` } });
}));

qboRouter.post('/test', requirePermission('settings', 'write'), handle(async (_req, res) => {
  res.json({ success: true, data: await qbo().testConnection() });
}));

qboRouter.get('/accounts', requirePermission('reports', 'read'), handle(async (_req, res) => {
  res.json({ success: true, data: await qbo().chartOfAccounts() });
}));

qboRouter.post('/prefill', requirePermission('settings', 'write'), handle(async (req, res) => {
  const set = await prefill();
  await audit(req, { action: 'update', entity: 'account_mapping', entityId: QBO, after: set });
  res.json({ success: true, data: set });
}));

qboRouter.delete('/', requirePermission('settings', 'write'), handle(async (req, res) => {
  await db.getAdapter().deleteAccountingConnection(QBO);
  await audit(req, { action: 'delete', entity: 'accounting_connection', entityId: QBO });
  res.json({ success: true, data: null });
}));

const back = (res: Response, outcome: 'connected' | 'error', reason?: string) =>
  res.redirect(`${screen}?${new URLSearchParams({ qbo: outcome, ...(reason ? { reason } : {}) }).toString()}`);

/** Everything after Intuit sends the browser back, inside the org the state names. */
async function finishConnect(req: Request, res: Response, orgId: string, nonce: string): Promise<void> {
  if (!(await db.getAdapter().consumeConnectNonce(QBO, nonce, Date.now()))) {
    return back(res, 'error', 'This connect link was already used or has expired. Start Connect again.');
  }
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const realmId = typeof req.query.realmId === 'string' ? req.query.realmId : '';
  if (!code) return back(res, 'error', 'Intuit did not send an authorization code. Start Connect again.');
  try {
    await qbo().exchangeCode(code, realmId, redirectUriOf(req));
    const test = await qbo().testConnection();
    if (!test.ok) return back(res, 'error', test.message);
    await prefill();
  } catch (error) {
    if (!(error instanceof QboError)) {
      logger.error(`QuickBooks connect failed for organization ${orgId}: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    return back(res, 'error', error instanceof QboError ? error.message : 'Something went wrong while connecting. Try again.');
  }
  return back(res, 'connected');
}

export const qboCallbackRouter = Router();

qboCallbackRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const state = verifyState(req.query.state, Date.now());
    if (!state || !(await orgExists(db.getAdapter(), state.orgId))) {
      return back(res, 'error', 'This connect link is not valid. Start Connect again.');
    }
    if (req.query.error) {
      return back(res, 'error', req.query.error === 'access_denied' ? 'You declined access in QuickBooks. Use Connect to try again.' : 'Intuit reported a problem. Use Connect to try again.');
    }
    return await runWithOrg(state.orgId, () => finishConnect(req, res, state.orgId, state.nonce));
  } catch (error) {
    return next(error);
  }
});
