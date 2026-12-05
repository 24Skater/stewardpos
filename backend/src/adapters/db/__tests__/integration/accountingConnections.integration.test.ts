import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';

/**
 * accounting_connections against a real Postgres as the app role under row-level security: org B sees,
 * spends and deletes none of org A's connection, and a connect nonce is spendable once.
 */
let h: Harness;
const mark = tag();
const ORG_A = '00000000-0000-4000-8000-0000000040a1';
const ORG_B = '00000000-0000-4000-8000-0000000040b2';
const ORGS = [ORG_A, ORG_B];

const conn = (credentials: string, nonce: string | null) => ({
  provider: 'qbo', credentials, realmId: '123456', environment: 'sandbox' as const,
  connectNonce: nonce, connectExpiresAt: Date.now() + 60_000, connectedAt: null,
});

beforeAll(async () => {
  h = await connect();
  for (const [i, orgId] of ORGS.entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
  }
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM accounting_connections WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
  await h.close();
});

describe('accounting connections', () => {
  it('shows org B nothing of org A and keeps one connection per org', async () => {
    const a = h.as(ORG_A);
    const b = h.as(ORG_B);
    await a.saveAccountingConnection(conn(`${mark}-a1`, 'nonce-a'));
    await a.saveAccountingConnection(conn(`${mark}-a2`, 'nonce-a'));
    expect((await a.getAccountingConnection('qbo'))?.credentials).toBe(`${mark}-a2`);
    expect(await b.getAccountingConnection('qbo')).toBeNull();

    expect(await b.consumeConnectNonce('qbo', 'nonce-a', Date.now())).toBe(false);
    await b.deleteAccountingConnection('qbo');
    expect(await a.getAccountingConnection('qbo')).not.toBeNull();

    expect(await a.consumeConnectNonce('qbo', 'nonce-a', Date.now())).toBe(true);
    expect(await a.consumeConnectNonce('qbo', 'nonce-a', Date.now())).toBe(false);
    await a.deleteAccountingConnection('qbo');
    expect(await a.getAccountingConnection('qbo')).toBeNull();
  });
});
