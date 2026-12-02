import { timingSafeEqual } from 'node:crypto';
import config from '../../config';
import { SERVICE_TOKEN_PREFIX } from '../../config/platform';

/**
 * Verifying calls from the Steward console. It authenticates to this app as a machine:
 * `Authorization: Bearer stw_svc_pos_<secret>`. This app holds exactly one such secret, its own, so a
 * token issued to another product is not accepted here.
 */
const EXPECTED_PREFIX = SERVICE_TOKEN_PREFIX;

/** timingSafeEqual throws on a length mismatch, so unequal lengths return first; a length is not a secret. */
function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** An app deployed without PLATFORM_SERVICE_TOKEN refuses platform calls rather than accepting or crashing. */
export function isPlatformRequest(authorization: string | undefined): boolean {
  const expected = config.platform.serviceToken;
  if (!expected || !expected.startsWith(EXPECTED_PREFIX) || !authorization) return false;

  const [scheme, token] = authorization.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !token) return false;
  return constantTimeEquals(token, expected);
}
