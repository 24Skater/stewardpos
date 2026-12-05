import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';

/**
 * Account mappings and the sync log against a real Postgres as the app role under row-level security:
 * org B sees and changes none of org A's rows, a default mapping is unique per kind, and the journal
 * facts query runs.
 */
let h: Harness;
const mark = tag();
const ORG_A = '00000000-0000-4000-8000-0000000039a1';
const ORG_B = '00000000-0000-4000-8000-0000000039b2';
const ORGS = [ORG_A, ORG_B];

beforeAll(async () => {
  h = await connect();
  for (const [i, orgId] of ORGS.entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
  }
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM account_mappings WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM accounting_sync_log WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
  await h.close();
});

describe('account mappings', () => {
  it('shows org B none of org A rows and keeps one default per kind in each', async () => {
    const a = h.as(ORG_A);
    const b = h.as(ORG_B);
    await a.setAccountMapping('tender', null, `${mark} A cash`);
    await a.setAccountMapping('tender', null, `${mark} A cash 2`);
    await a.setAccountMapping('tender', 'card', `${mark} A card`);
    await b.setAccountMapping('tender', null, `${mark} B cash`);

    const rowsA = (await a.listAccountMappings()).filter((m) => m.accountRef.startsWith(mark));
    expect(rowsA.map((m) => m.accountRef).sort()).toEqual([`${mark} A card`, `${mark} A cash 2`]);
    const rowsB = (await b.listAccountMappings()).filter((m) => m.accountRef.startsWith(mark));
    expect(rowsB.map((m) => m.accountRef)).toEqual([`${mark} B cash`]);

    const aRow = rowsA[0];
    expect(await b.deleteAccountMapping(aRow.id)).toBe(false);
    expect(await a.deleteAccountMapping(aRow.id)).toBe(true);
  });
});

describe('accounting sync log', () => {
  it('keeps each org its own row per provider and day, and never shows org B org A rows', async () => {
    await h.as(ORG_A).recordAccountingSync({ provider: mark, businessDate: '2026-01-15', status: 'failed', externalRef: null, error: 'down' });
    await h.as(ORG_A).recordAccountingSync({ provider: mark, businessDate: '2026-01-15', status: 'posted', externalRef: 'JE-1', error: null });
    await h.as(ORG_B).recordAccountingSync({ provider: mark, businessDate: '2026-01-15', status: 'pending', externalRef: null, error: null });

    expect(await h.as(ORG_A).listAccountingSyncs(mark)).toEqual([
      { provider: mark, businessDate: '2026-01-15', status: 'posted', externalRef: 'JE-1', error: null },
    ]);
    expect((await h.as(ORG_B).listAccountingSyncs(mark)).map((s) => s.status)).toEqual(['pending']);
  });
});

describe('journal facts', () => {
  it('reads without error for an org with no activity', async () => {
    expect(await h.as(ORG_B).getJournalFacts(0, Date.now())).toEqual([]);
  });
});
