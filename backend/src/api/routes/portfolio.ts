import { Router, Response, NextFunction } from 'express';
import { authenticate, AuthRequest } from '../middleware/auth';
import { ForbiddenError, NotFoundError } from '../../utils/errors';
import { isHosted } from '../../services/platform/domain';
import { getHostedPortfolio, getStandalonePortfolio } from '../../services/portfolio';

const router = Router();

/**
 * GET /api/portfolio
 * One card per org the caller works in, each with five aggregate figures where their role there allows
 * reports (T-63). Read-only, password sessions only: a till session rests on a device, not on a person.
 * Hosted needs a linked identity; the list is that identity's own, never taken from the request.
 */
router.get('/', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (req.tillSession) throw new ForbiddenError('Sign in with your password to see your organizations.');
    if (isHosted()) {
      if (!req.user?.identityId) throw new NotFoundError('Organization');
      res.json({ success: true, data: await getHostedPortfolio(req.user.identityId) });
      return;
    }
    res.json({ success: true, data: await getStandalonePortfolio(String(req.orgId), req.user?.roles ?? []) });
  } catch (error) {
    next(error);
  }
});

export default router;
