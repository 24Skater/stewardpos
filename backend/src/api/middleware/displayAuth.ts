import { Response, NextFunction, Request } from 'express';
import { AuthenticationError } from '../../utils/errors';
import db from '../../services/database';
import { verifyDisplayToken } from '../../services/customerDisplays';
import type { CustomerDisplay } from '../../adapters/db/customerDisplays';

/**
 * `X-Display-Token`, the credential minted when a customer display is paired.
 *
 * Used ONLY by `GET /api/display/stream` and `POST /api/display/tip`. Nothing else reads this header
 * and the token has its own `sdt_` prefix, so it cannot authenticate as a till, a user or an API key.
 */
export interface DisplayRequest extends Request {
  display?: CustomerDisplay;
}

export async function requireDisplayToken(req: DisplayRequest, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers['x-display-token'];
    const token = Array.isArray(header) ? header[0] : header;
    if (!token) throw new AuthenticationError('X-Display-Token is required');

    const result = await verifyDisplayToken(db.getAdapter(), token);
    if (result === 'invalid' || result === 'revoked') {
      throw new AuthenticationError('X-Display-Token is invalid or has been revoked');
    }
    req.display = result.display;
    next();
  } catch (error) {
    next(error);
  }
}
