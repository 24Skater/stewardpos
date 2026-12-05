import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect, tag, type Harness } from './harness';

/**
 * Configurable tenders (T-68) against a real Postgres as the app role under forced row-level security:
 * org B sees and changes none of org A's types, names are unique per org without regard to case, a custom
 * tender is recorded on a sale with its name, and a type a sale used cannot be deleted.
 */
let h: Harness;
const mark = tag();
const ORG_A = '00000000-0000-4000-8000-0000000068a1';
const ORG_B = '00000000-0000-4000-8000-0000000068b2';
const ORGS = [ORG_A, ORG_B];
const NEW = { name: `${mark} Venmo`, enabled: true, referenceMode: 'required', referenceLabel: 'Handle' } as const;

beforeAll(async () => {
  h = await connect();
  for (const [i, orgId] of ORGS.entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
  }
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM orders WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM tender_types WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
  await h.close();
});

describe('tender types under row-level security', () => {
  it('shows org B none of org A types, and neither org can change the other\'s', async () => {
    const a = h.as(ORG_A);
    const b = h.as(ORG_B);
    const created = await a.createTenderType(NEW);

    expect(await a.getTenderType(created.id)).toMatchObject({ name: NEW.name, referenceMode: 'required' });
    expect(await b.getTenderType(created.id)).toBeNull();
    expect((await b.listTenderTypes()).some((t) => t.id === created.id)).toBe(false);
    expect(await b.updateTenderType(created.id, { name: 'Hijacked' })).toBeNull();
    expect(await b.deleteTenderType(created.id)).toBe('missing');
    expect((await a.getTenderType(created.id))?.name).toBe(NEW.name);
  });

  it('keeps a name unique per org regardless of case, and lets another org reuse it', async () => {
    const a = h.as(ORG_A);
    await a.createTenderType({ ...NEW, name: `${mark} Cash App` });
    await expect(a.createTenderType({ ...NEW, name: `${mark} CASH APP` })).rejects.toThrow('already exists');
    await expect(h.as(ORG_B).createTenderType({ ...NEW, name: `${mark} cash app` })).resolves.toMatchObject({ enabled: true });
  });
});

describe('a custom tender on a sale', () => {
  it('records the type and name, survives a rename, and pins the type against deletion', async () => {
    const a = h.as(ORG_A);
    const type = await a.createTenderType({ ...NEW, name: `${mark} Check`, referenceLabel: 'Check #' });
    const order = await a.createOrder({
      items: [],
      subtotal: 10,
      total: 10,
      paymentMethod: `${mark} Check`,
      payments: [{ method: 'custom', amount: 10, reference: '1042', tenderTypeId: type.id, tenderName: `${mark} Check` }],
    });
    await a.updateTenderType(type.id, { name: `${mark} Check Renamed`, enabled: false });

    const read = await a.getOrderById(String(order.id));
    expect(read?.payments).toEqual([
      expect.objectContaining({ method: 'custom', reference: '1042', tenderTypeId: type.id, tenderName: `${mark} Check` }),
    ]);
    expect(await a.deleteTenderType(type.id)).toBe('in_use');

    const facts = (await a.getJournalFacts(Date.now() - 60_000, Date.now() + 60_000)).filter((f) => f.kind === 'tender');
    expect(facts).toContainEqual(expect.objectContaining({ ref: `custom:${type.id}`, cents: 1000 }));
    const mix = await a.getPaymentMix({ from: Date.now() - 60_000, to: Date.now() + 60_000 });
    // Reports group by the type and show its current name (T-71); the order above keeps the name it was paid under.
    expect(mix).toContainEqual({ method: `${mark} Check Renamed`, count: 1, amount: 10 });
  });
});
