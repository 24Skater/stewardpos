import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { appPoolConfig, withPool } from './dbPools';
import { DEFAULT_ROLES } from './defaultRoles';
import { BCRYPT_ROUNDS } from './hashing';
import { sendEmail } from './email';
import { runWithOrg } from './orgContext';
import { isValidSlug } from './platform/domain';

/**
 * The console's provisioning request (steward-platform `apps/console/src/lib/provisioning.ts`,
 * `ProvisionRequest`). `branding` is sent too; POS has no use for it yet, so it is ignored.
 */
export const provisionSchema = z.object({
  orgId: z.string().uuid(),
  slug: z.string().min(2).max(63),
  organizationName: z.string().trim().min(1).max(200),
  ownerEmail: z.string().email().optional(),
});
export type ProvisionRequest = z.infer<typeof provisionSchema>;

export type ProvisionResult =
  | { ok: true; created: boolean }
  | { ok: false; status: 400 | 409 | 502; error: string };

/** Arbitrary constant; one provisioning per org at a time, so a retry racing the first call waits. */
const LOCK_KEY = 4_740_002;
const UNIQUE_VIOLATION = '23505';

/** Meets `passwordPolicy` (12+): a one-time credential for the console's owner, to be changed at first sign-in. */
function temporaryPassword(): string {
  return crypto.randomBytes(18).toString('base64url');
}

/**
 * Creates an org: its row, default roles, settings, and (when the console names an owner) a first admin.
 * One transaction, run as the new org so the app role's row-level security lets it in: the organizations
 * policy admits exactly the row whose id is the current org. Idempotent on the console's org id: a replay
 * changes nothing about an existing org, and only gives an owner to one that has no users at all.
 *
 * The owner's temporary password goes out by email before COMMIT, and only a delivered ('sent') email
 * lets the transaction commit: an undeliverable credential must not leave a church nobody can enter.
 * `users.email` is unique across orgs (see the T-49 notes), so an owner address in use elsewhere is a 409.
 */
export function provisionOrg(request: ProvisionRequest): Promise<ProvisionResult> {
  const slug = request.slug.trim().toLowerCase();
  if (!isValidSlug(slug)) return Promise.resolve({ ok: false, status: 400, error: 'invalid_slug' });

  return runWithOrg(request.orgId, () =>
    withPool(appPoolConfig(), async (pool) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.org_id', $1, true)", [request.orgId]);
        await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [LOCK_KEY]);

        const inserted = await client.query(
          'INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING RETURNING id',
          [request.orgId, request.organizationName, slug]
        );
        const created = inserted.rows.length > 0;

        for (const role of DEFAULT_ROLES) {
          await client.query(
            'INSERT INTO roles (name, system_role, permissions) VALUES ($1, $2, $3::jsonb) ON CONFLICT (org_id, name) DO NOTHING',
            [role.name, role.system_role, role.permissions]
          );
        }
        await client.query('INSERT INTO settings (store_name) VALUES ($1) ON CONFLICT (org_id) DO NOTHING', [
          request.organizationName,
        ]);

        const users = await client.query('SELECT COUNT(*)::int AS count FROM users');
        if (request.ownerEmail && users.rows[0].count === 0) {
          const failure = await grantOwner(client, request.ownerEmail, request.organizationName);
          if (failure) {
            await client.query('ROLLBACK');
            return failure;
          }
        }
        await client.query('COMMIT');
        return { ok: true, created } as const;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        // Only the slug can collide here: the id has ON CONFLICT, and the email insert is guarded below.
        if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
          return { ok: false, status: 409, error: 'slug_taken' } as const;
        }
        throw error;
      } finally {
        client.release();
      }
    })
  );
}

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

async function grantOwner(client: Client, email: string, orgName: string): Promise<ProvisionResult | null> {
  const password = temporaryPassword();
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const user = await client.query(
    `INSERT INTO users (email, password_hash, name, status) VALUES ($1, $2, $3, 'active')
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [email.trim().toLowerCase(), passwordHash, email.split('@')[0]]
  );
  if (user.rows.length === 0) return { ok: false, status: 409, error: 'owner_email_taken' };

  await client.query(
    `INSERT INTO user_roles (user_id, role_id)
     SELECT $1, id FROM roles WHERE system_role = 'admin'`,
    [user.rows[0].id]
  );

  const sent = await sendEmail({
    to: email,
    subject: `Your ${orgName} StewardPOS account`,
    text: `Your StewardPOS administrator account is ready.\n\nEmail: ${email}\nTemporary password: ${password}\n\nSign in and change this password.`,
    template: 'provisioning',
    sensitive: true,
  });
  // 'logged' means the console adapter wrote it to a log, which delivered nothing.
  return sent.status === 'sent' ? null : { ok: false, status: 502, error: 'owner_email_undeliverable' };
}
