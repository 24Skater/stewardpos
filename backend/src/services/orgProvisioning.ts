import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { appPoolConfig, withPool } from './dbPools';
import db from './database';
import { identityHasOtherOrgs, setIdentityPassword } from './systemDb';
import { DEFAULT_ROLES } from './defaultRoles';
import { BCRYPT_ROUNDS } from './hashing';
import { hashInviteToken, newInviteToken } from './inviteToken';
import { issueInvite, mailInvite } from './userInvites';
import { runWithOrg } from './orgContext';
import { isValidSlug, tenantOrigin } from './platform/domain';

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
  /** `inviteUrl` is set whenever an owner invite was issued, so the console can show it if the mail never arrives. */
  | { ok: true; created: boolean; inviteUrl?: string }
  | { ok: false; status: 400 | 409; error: string };

/** Arbitrary constant; one provisioning per org at a time, so a retry racing the first call waits. */
export const LOCK_KEY = 4_740_002;
const UNIQUE_VIOLATION = '23505';
const SLUG_CONSTRAINT = 'organizations_slug_key';

type Client = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

/** What the transaction decided about the owner: whether an invite was issued for this address. */
interface OwnerOutcome {
  invited?: string;
  /** The owner's identity, whose temporary password the new link replaces (T-62b: sign-in reads the identity). */
  resetIdentityId?: string;
}

/**
 * Creates an org: its row, default roles, settings, and (when the console names an owner) a first admin
 * who sets their own password from a one-time invite link. One transaction, run as the new org so the app
 * role's row-level security lets it in: the organizations policy admits exactly the row whose id is the
 * current org. Idempotent on the console's org id: a replay changes nothing about an existing org (a
 * different slug is a 409), except that an owner who has not yet accepted gets a fresh link, and the old
 * one stops working.
 *
 * The link is mailed after COMMIT and returned as `inviteUrl` either way: a failed send is still a 201/200,
 * so the console can show the link instead of failing until mail works. Only the token's hash is stored.
 * An owner address that already has a sign-in (a person who works in another org) gets the same invite: the
 * accept page then asks for their existing password and links it (T-62c). It is never a 409.
 */
export async function provisionOrg(request: ProvisionRequest): Promise<ProvisionResult> {
  const slug = request.slug.trim().toLowerCase();
  if (!isValidSlug(slug)) return { ok: false, status: 400, error: 'invalid_slug' };

  // Before the transaction opens: bcrypt must not hold a connection and the advisory lock. The account
  // gets a random password nobody knows; the invite is the only way in.
  const token = newInviteToken();
  const unusableHash = request.ownerEmail ? await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), BCRYPT_ROUNDS) : '';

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

        // Every org starts with the Zelle payment type, off (migration 075 does the same for existing orgs).
        await client.query(
          "INSERT INTO tender_types (name, enabled, reference_mode, reference_label, legacy_method) VALUES ('Zelle', FALSE, 'optional', 'Confirmation #', 'zelle') ON CONFLICT DO NOTHING"
        );

        const owner: OwnerOutcome = request.ownerEmail
          ? await grantOwner(client, request.ownerEmail, unusableHash, hashInviteToken(token))
          : {};
        await client.query('COMMIT');
        return { result: { ok: true, created } as ProvisionResult, invited: owner.invited, resetIdentityId: owner.resetIdentityId };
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

  if (!outcome.invited || !outcome.result.ok) return outcome.result;
  // After COMMIT, because the identity is on the system path: the temporary password stops working everywhere.
  // An identity that also works in another org keeps its password: one org's invite never resets it.
  if (outcome.resetIdentityId && !(await identityHasOtherOrgs(db.getAdapter(), outcome.resetIdentityId, request.orgId))) await setIdentityPassword(db.getAdapter(), outcome.resetIdentityId, unusableHash);
  const inviteUrl = `${tenantOrigin(slug)}/accept-invite#token=${token}`;
  await mailInvite(request.orgId, outcome.invited, inviteUrl, request.organizationName);
  return { ...outcome.result, inviteUrl };
}

/** Only the slug constraint this transaction can race on maps to a 409; anything else is a real failure. */
function uniqueViolation(error: unknown): ProvisionResult | null {
  const { code, constraint } = error as { code?: string; constraint?: string };
  if (code !== UNIQUE_VIOLATION) return null;
  if (constraint === SLUG_CONSTRAINT) return { ok: false, status: 409, error: 'slug_taken' };
  return null;
}

/**
 * A new org's first admin, or a fresh invite for an owner who has not yet accepted the last one (or, for
 * an org provisioned before invites, has not replaced the temporary password). An org whose owner has set
 * a password is left alone, so a replay cannot reset or re-promote anyone.
 */
async function grantOwner(client: Client, rawEmail: string, unusableHash: string, tokenHash: string): Promise<OwnerOutcome> {
  const email = rawEmail.trim().toLowerCase();
  const users = await client.query('SELECT id, email, must_change_password, identity_id FROM users');

  if (users.rows.length === 0) {
    const user = await client.query(
      `INSERT INTO users (email, password_hash, name, status) VALUES ($1, $2, $3, 'active')
       ON CONFLICT (org_id, lower(email)) DO NOTHING RETURNING id`,
      [email, unusableHash, email.split('@')[0]]
    );
    // Only a concurrent replay can have created the row first (the advisory lock makes that unlikely): it issues the invite.
    if (user.rows.length === 0) return {};
    await client.query(
      `INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE system_role = 'admin'`,
      [user.rows[0].id]
    );
    // Unlinked: the account has no usable password, so it cannot sign in. Accepting the invite creates and
    // links an identity, or links the one this address already has (services/inviteAccept.ts).
    await issueInvite(client, String(user.rows[0].id), tokenHash);
    return { invited: email };
  }

  const [only] = users.rows;
  if (users.rows.length !== 1 || only.email !== email) return {};
  const invites = (await client.query('SELECT used_at FROM user_invites WHERE user_id = $1', [only.id])).rows;
  const awaitingInvite = invites.length > 0 && invites.every((invite) => invite.used_at == null);
  if (only.must_change_password !== true && !awaitingInvite) return {};
  // An owner still on a temporary password (an org from before invites, or an operator reset) loses it now:
  // the link replaces it, so the emailed or reset password stops working.
  if (only.must_change_password === true) {
    await client.query('UPDATE users SET password_hash = $2 WHERE id = $1 AND must_change_password', [only.id, unusableHash]);
  }
  // Defence in depth with the advisory lock: if the invite we read as unused is gone (spent meanwhile), issue nothing.
  const issued = await issueInvite(client, String(only.id), tokenHash, only.must_change_password !== true);
  return issued ? { invited: email, resetIdentityId: typeof only.identity_id === 'string' ? only.identity_id : undefined } : {};
}
