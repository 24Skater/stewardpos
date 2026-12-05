import { appPoolConfig, withPool } from './dbPools';
import { sendEmail } from './email';
import { hashInviteToken, INVITE_TTL_MS, newInviteToken } from './inviteToken';
import logger from '../utils/logger';
import { runWithOrg } from './orgContext';
import { tenantOrigin } from './platform/domain';

export type InviteClient = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

/** One live invite per user: a replay replaces the token, so the link mailed before stops working. */
export async function issueInvite(client: InviteClient, userId: string, tokenHash: string, requireReplaced = false): Promise<boolean> {
  const removed = await client.query('DELETE FROM user_invites WHERE user_id = $1 AND used_at IS NULL RETURNING id', [userId]);
  if (requireReplaced && removed.rows.length === 0) return false;
  // The database clock, so the accept route's `expires_at > NOW()` compares like with like.
  await client.query(
    'INSERT INTO user_invites (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + make_interval(secs => $3))',
    [userId, tokenHash, INVITE_TTL_MS / 1000]
  );
  return true;
}

/**
 * Best effort: a failed send is not a failed invite. One text for everyone, because the sender cannot know
 * (and an org must not learn) whether the address already has a StewardPOS sign-in: the person finds out
 * on the accept page. The link is only ever mailed, never returned to an org admin.
 */
export async function mailInvite(orgId: string, to: string, url: string, orgName: string): Promise<boolean> {
  const sent = await runWithOrg(orgId, () =>
    sendEmail({
      to,
      subject: `Join ${orgName} on StewardPOS`,
      text: `You have been added to ${orgName} on StewardPOS.\n\nOpen this link to finish (it works once and expires in 72 hours). If you already have a StewardPOS sign-in, enter your existing password there; otherwise you will choose one.\n\nLink: ${url}\n\nYour sign-in email is ${to}.`,
      template: 'provisioning',
      sensitive: true,
      purpose: 'platform',
    })
  ).catch(() => ({ status: 'failed' as const }));
  // The org id only: the address, link and token stay out of every log.
  if (sent.status !== 'sent') logger.warn(`[invite] Invite mail not delivered for org ${orgId}`);
  return sent.status === 'sent';
}

/**
 * Invites an unlinked users row of the current org (hosted only: the link needs the org's own host) and
 * mails the link. Returns whether the mail went out; the link itself goes nowhere else, so an org admin
 * cannot use it to take over the account.
 */
export async function inviteUser(orgId: string, userId: string, email: string): Promise<boolean> {
  const token = newInviteToken();
  const org = await runWithOrg(orgId, () =>
    withPool(appPoolConfig(), async (pool) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
        await issueInvite(client, userId, hashInviteToken(token));
        const [found] = (await client.query('SELECT name, slug FROM organizations WHERE id = $1', [orgId])).rows;
        await client.query('COMMIT');
        return found;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    })
  );
  if (!org) throw new Error('The organization of an invite was not found');
  return mailInvite(orgId, email, `${tenantOrigin(String(org.slug))}/accept-invite#token=${token}`, String(org.name));
}
