import path from 'path';
import { ValidationError } from '../utils/errors';

/**
 * Refuse any prefix or filename that is not a single plain path segment.
 *
 * `upload.ts` already validates the filename on the delete path, and derives it
 * from a uuid on the write path, so in normal operation nothing invalid reaches
 * a store. This exists because that is a statement about today's callers: the
 * port is a filesystem-shaped API, and every future caller of one of those is a
 * chance to reintroduce `../../../etc/passwd`. Enforcing it at the boundary
 * means the guarantee holds no matter who calls.
 *
 * S3 needs this as much as the local disk does. Keys there are opaque strings,
 * so `..` is not special and will not escape a bucket — but it does silently
 * produce an object whose key nothing else will ever construct, so a file
 * uploaded that way could not be read back or deleted. Same rule, same reason.
 */
export function assertSafeKey(prefix: string, filename: string): void {
  // A prefix is one segment (`logos`) or an org-scoped pair (`<orgId>/logos`); each must be plain.
  const segments = [...prefix.split('/'), filename];
  const labels = [...prefix.split('/').map(() => 'prefix'), 'filename'];
  segments.forEach((segment, i) => {
    if (
      !segment ||
      segment !== path.basename(segment) ||
      segment === '.' ||
      segment === '..' ||
      segment.includes(String.fromCharCode(92)) ||
      segment.includes(String.fromCharCode(0))
    ) {
      throw new ValidationError(`Invalid storage ${labels[i]}`);
    }
  });
  if (prefix.split('/').length > 2) throw new ValidationError('Invalid storage prefix');
}
