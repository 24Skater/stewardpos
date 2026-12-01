import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'crypto';

const ITERATIONS = 4096;

const hmac = (key: Buffer, data: string): Buffer => createHmac('sha256', key).update(data).digest();

/**
 * A Postgres SCRAM-SHA-256 verifier (RFC 5802 / 7677), so `CREATE/ALTER ROLE ... PASSWORD` is handed a
 * one-way verifier instead of the plaintext, which would otherwise travel in a statement that server
 * logs (log_statement, auto_explain, pg_stat_statements) can capture.
 *
 * Format: `SCRAM-SHA-256$<iterations>:<salt b64>$<StoredKey b64>:<ServerKey b64>`.
 *
 * shortcut: SASLprep is approximated by NFKC normalisation, which is identical for ASCII passwords
 * (every generated secret here), upgrade if non-ASCII passwords must match other SCRAM clients exactly.
 */
export function scramSha256Verifier(password: string, salt: Buffer = randomBytes(16)): string {
  const salted = pbkdf2Sync(password.normalize('NFKC'), salt, ITERATIONS, 32, 'sha256');
  const storedKey = createHash('sha256').update(hmac(salted, 'Client Key')).digest();
  const serverKey = hmac(salted, 'Server Key');
  return `SCRAM-SHA-256$${ITERATIONS}:${salt.toString('base64')}$${storedKey.toString('base64')}:${serverKey.toString('base64')}`;
}
