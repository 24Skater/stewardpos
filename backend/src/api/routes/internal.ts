import { Router, Request, Response } from 'express';
import config from '../../config';
import logger from '../../utils/logger';
import { rootDomain } from '../../services/platform/domain';
import { isPlatformRequest } from '../../services/platform/serviceToken';
import { clearHostOrgCache } from '../../services/platform/access';
import { provisionOrg, provisionSchema } from '../../services/orgProvisioning';

const router = Router();

/**
 * POST /api/internal/provision
 *
 * Called by the Steward console when a church signs up for POS (`PROVISION_URL_POS`, with
 * `SERVICE_TOKEN_POS`). The console retries with backoff and fails fast on any 4xx but 429, so a
 * permanent problem (a taken slug) reaches an operator, and a transient one (5xx) is retried. Answers
 * `{ state: 'ready', orgId, created }` like the other apps. Not a tenant route: it has no session and
 * no org until it makes one.
 */
router.post('/provision', async (req: Request, res: Response) => {
  if (!isPlatformRequest(req.headers.authorization)) {
    return res.status(401).json({ state: 'failed', error: 'unauthorized' });
  }
  // A standalone install has one org, made by setup; a second would make every request ambiguous.
  if (!rootDomain() || config.database.adapter !== 'postgres') {
    return res.status(404).json({ state: 'failed', error: 'not_hosted' });
  }

  const parsed = provisionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ state: 'failed', error: 'invalid_request', detail: parsed.error.issues[0]?.message });
  }

  try {
    const result = await provisionOrg(parsed.data);
    clearHostOrgCache(); // this replica may have cached the new host as unknown
    if (!result.ok) return res.status(result.status).json({ state: 'failed', error: result.error });
    return res.status(result.created ? 201 : 200).json({ state: 'ready', orgId: parsed.data.orgId, created: result.created, inviteUrl: result.inviteUrl });
  } catch (error) {
    logger.error('[provision] Failed', error);
    return res.status(500).json({ state: 'failed', error: 'internal' });
  }
});

export default router;
