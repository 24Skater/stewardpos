import { Request, Response, NextFunction } from 'express';
import { AuthenticationError } from '../../utils/errors';
import db from '../../services/database';
import { verifyDisplayToken, type VerifiedDisplay } from '../../services/customerDisplays';
import { DISPLAY_TOKEN_INVALID } from './registerErrorCodes';
import { runWithOrg } from '../../services/orgContext';
import { assertTenantAccess } from '../../services/platform/access';

export interface DisplayRequest extends Request {
  /** The display the presented `X-Display-Token` proves; set by {@link requireDisplayToken}. */
  display?: VerifiedDisplay;
}

/**
 * Require a valid, unrevoked `X-Display-Token`.
 *
 * Deliberately separate from `authenticate` and `requireRegisterToken`: it reads a different header
 * from a different table, and sets only `req.display`, never `req.user`. A display token therefore
 * satisfies no other route in the API, which is what keeps a screen on the counter from being a
 * credential for anything but its own register's current sale.
 */
export async function requireDisplayToken(req: DisplayRequest, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers['x-display-token'];
    const token = Array.isArray(header) ? header[0] : header;
    const display = token ? await verifyDisplayToken(db.getAdapter(), token) : null;
    if (!display) {
      throw new AuthenticationError('X-Display-Token is missing, invalid, or has been revoked', DISPLAY_TOKEN_INVALID);
    }
    await assertTenantAccess(req, display.orgId);
    req.display = display;
    // The display's org: its stream re-reads the sale every few seconds, and each read runs here.
    runWithOrg(display.orgId, next);
  } catch (error) {
    next(error);
  }
}
