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
  slug: z.string().min(2).max(31),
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
const SLUG_CONSTRAINT = 'organizations_slug_key';
const EMAIL_CONSTRAINT = 'users_email_key';

/** Meets `passwordPolicy` (12+): a one-time credential for the console's owner, replaced at first sign-in. */
function temporaryPassword(): string {
  return crypto.randomBytes(18).toString('base64url');
}

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

/** What the transaction decided about the owner: a credential to mail, or nothing to send. */
interface OwnerOutcome {
  failure?: ProvisionResult;
  mail?: { to: string; password: string };
  /** A replay's new hash: stored only once its mail is sent, so the password already mailed keeps working until then. */
  rotate?: { email: string; passwordHash: string };
}

/**
 * Creates an org: its row, default roles, settings, and (when the console names an owner) a first admin
 * flagged `must_change_password`. One transaction, run as the new org so the app role's row-level
 * security lets it in: the organizations policy admits exactly the row whose id is the current org.
 * Idempotent on the console's org id: a replay changes nothing about an existing org (a different slug
 * is a 409), except that an owner who has never changed the temporary password gets a fresh one.
 *
 * The temporary password is mailed after COMMIT. A send that fails answers 502, the console retries, and
 * the replay mails a fresh password again, so a lost mail never strands a church. `users.email` is unique
 * across orgs (see the T-49 notes), so an owner address used in another org is a 409.
 */
export async function provisionOrg(request: ProvisionRequest): Promise<ProvisionResult> {
  const slug = request.slug.trim().toLowerCase();
  if (!isValidSlug(slug)) return { ok: false, status: 400, error: 'invalid_slug' };

  // Hashed before the transaction opens: bcrypt must not hold a connection and the advisory lock.
  const password = request.ownerEmail ? temporaryPassword() : null;
  const passwordHash = password ? await bcrypt.hash(password, BCRYPT_ROUNDS) : null;

  const outcome = await runWithOrg(request.orgId, () =>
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
        if (!created) {
          const [existing] = (await client.query('SELECT slug FROM organizations WHERE id = $1', [request.orgId])).rows;
          if (existing?.slug !== slug) {
            await client.query('ROLLBACK');
            return { result: { ok: false, status: 409, error: 'slug_mismatch' } as const };
          }
        }

        for (const role of DEFAULT_ROLES) {
          await client.query(
            'INSERT INTO roles (name, system_role, permissions) VALUES ($1, $2, $3::jsonb) ON CONFLICT (org_id, name) DO NOTHING',
            [role.name, role.system_role, role.permissions]
          );
        }
        await client.query('INSERT INTO settings (store_name) VALUES ($1) ON CONFLICT (org_id) DO NOTHING', [
          request.organizationName,
        ]);

        const owner: OwnerOutcome =
          request.ownerEmail && password && passwordHash
            ? await grantOwner(client, request.ownerEmail, passwordHash, password)
            : {};
        if (owner.failure) {
          await client.query('ROLLBACK');
          return { result: owner.failure };
        }
        await client.query('COMMIT');
        return { result: { ok: true, created } as ProvisionResult, mail: owner.mail, rotate: owner.rotate };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        const failure = uniqueViolation(error);
        if (failure) return { result: failure };
        throw error;
      } finally {
        client.release();
      }
    })
  );

  if (outcome.mail && outcome.result.ok) {
    const delivered = await mailOwner(request.orgId, outcome.mail, request.organizationName);
    if (!delivered) return { ok: false, status: 502, error: 'owner_email_undeliverable' };
    if (outcome.rotate) await rotatePassword(request.orgId, outcome.rotate);
  }
  return outcome.result;
}

/** Only the two constraints this transaction can race on map to a 409; anything else is a real failure. */
function uniqueViolation(error: unknown): ProvisionResult | null {
  const { code, constraint } = error as { code?: string; constraint?: string };
  if (code !== UNIQUE_VIOLATION) return null;
  if (constraint === SLUG_CONSTRAINT) return { ok: false, status: 409, error: 'slug_taken' };
  if (constraint === EMAIL_CONSTRAINT) return { ok: false, status: 409, error: 'owner_email_taken' };
  return null;
}

/**
 * A new org's first admin, or a fresh temporary password for an owner who has not yet replaced the last
 * one. An org whose users have all chosen their own passwords is left alone, so a replay cannot reset or
 * re-promote anyone.
 */
async function grantOwner(client: Client, rawEmail: string, passwordHash: string, password: string): Promise<OwnerOutcome> {
  const email = rawEmail.trim().toLowerCase();
  const users = await client.query('SELECT email, must_change_password FROM users');

  if (users.rows.length === 0) {
    const user = await client.query(
      `INSERT INTO users (email, password_hash, name, status, must_change_password) VALUES ($1, $2, $3, 'active', true)
       ON CONFLICT (email) DO NOTHING RETURNING id`,
      [email, passwordHash, email.split('@')[0]]
    );
    if (user.rows.length === 0) return { failure: { ok: false, status: 409, error: 'owner_email_taken' } };
    await client.query(
      `INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE system_role = 'admin'`,
      [user.rows[0].id]
    );
    return { mail: { to: email, password } };
  }

  const pending = users.rows.length === 1 && users.rows[0].email === email && users.rows[0].must_change_password === true;
  if (!pending) return {};
  return { mail: { to: email, password }, rotate: { email, passwordHash } };
}

async function mailOwner(orgId: string, mail: { to: string; password: string }, orgName: string): Promise<boolean> {
  const sent = await runWithOrg(orgId, () =>
    sendEmail({
      to: mail.to,
      subject: `Your ${orgName} StewardPOS account`,
      text: `Your StewardPOS administrator account is ready.\n\nEmail: ${mail.to}\nTemporary password: ${mail.password}\n\nYou will be asked to choose a new password when you sign in.`,
      template: 'provisioning',
      sensitive: true,
      purpose: 'platform',
    })
  );
  // 'logged' means the console adapter wrote it to a log, which delivered nothing.
  return sent.status === 'sent';
}

/** Only while the owner still has not chosen a password: one who just did is never overwritten. */
function rotatePassword(orgId: string, rotate: { email: string; passwordHash: string }): Promise<void> {
  return runWithOrg(orgId, () =>
    withPool(appPoolConfig(), async (pool) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
        await client.query('UPDATE users SET password_hash = $1 WHERE email = $2 AND must_change_password', [
          rotate.passwordHash,
          rotate.email,
        ]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    })
  );
}
