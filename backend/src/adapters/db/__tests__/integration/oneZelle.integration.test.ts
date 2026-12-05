import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { connect, tag, type Harness } from './harness';

/**
 * T-71 against a real Postgres: the data step of migration 077 (the old Zelle switch becomes the Zelle payment
 * type, and the legacy account mapping is copied to it), and an invoice payment taken in a payment type posting
 * to that type's journal source under row-level security.
 */
let h: Harness;
const mark = tag();
const ORG_ON = '00000000-0000-4000-8000-0000000071a1';
const ORG_OFF = '00000000-0000-4000-8000-0000000071b2';
const ORG_NEW = '00000000-0000-4000-8000-0000000071c3';
const ORGS = [ORG_ON, ORG_OFF, ORG_NEW];

const FILE = path.join(__dirname, '../../../../../migrations/postgres/077_one_zelle_custom_tenders.sql');
/** Everything after the schema changes and before the version row: what changes data. */
function dataStep(): string {
  const sql = fs.readFileSync(FILE, 'utf8');
  return sql.slice(sql.indexOf('-- The migrator connects as the owner'), sql.indexOf('INSERT INTO schema_migrations'));
}

const zelle = async (orgId: string) =>
  (await h.query("SELECT id, enabled, reference_mode, reference_label, cashier_note, legacy_method FROM tender_types WHERE org_id = $1 AND lower(name) = 'zelle'", [orgId])).rows;
const tenderMappings = async (orgId: string) =>
  (await h.query("SELECT source_id, account_ref FROM account_mappings WHERE org_id = $1 AND source_kind = 'tender' ORDER BY source_id", [orgId])).rows;

beforeAll(async () => {
  h = await connect();
  for (const [i, orgId] of ORGS.entries()) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2) ON CONFLICT (id) DO NOTHING', [orgId, `${mark}-${i}`]);
    const on = orgId === ORG_ON || orgId === ORG_NEW;
    await h.query('INSERT INTO settings (org_id, config) VALUES ($1, $2::jsonb)', [
      orgId,
      JSON.stringify({ paymentMethods: { zelle: { enabled: on, destination: 'pay@shop.test' } } }),
    ]);
    await h.query('INSERT INTO account_mappings (org_id, source_kind, source_id, account_ref) VALUES ($1, $2, $3, $4)', [orgId, 'tender', 'zelle', `${mark} 1210`]);
  }
  // Orgs ON and OFF have the seeded Zelle type, off; NEW never had one.
  for (const orgId of [ORG_ON, ORG_OFF]) {
    await h.query("INSERT INTO tender_types (org_id, name, enabled, reference_mode, reference_label) VALUES ($1, 'Zelle', FALSE, 'optional', 'Confirmation #')", [orgId]);
  }
}, 30_000);

afterAll(async () => {
  await h.query('DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE org_id = ANY($1))', [ORGS]);
  await h.query('DELETE FROM orders WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM invoice_payments WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM invoices WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM account_mappings WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM tender_types WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM settings WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM campaigns WHERE org_id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
  await h.close();
});

describe('migration 077 data step', () => {
  it('enables or creates the Zelle type and copies the mapping only for orgs with the switch on', async () => {
    const seededId = String((await zelle(ORG_ON))[0].id);
    await h.query(dataStep());

    expect(await zelle(ORG_ON)).toEqual([expect.objectContaining({ id: seededId, enabled: true, reference_mode: 'optional' })]);
    expect(await tenderMappings(ORG_ON)).toEqual([
      { source_id: `custom:${seededId}`, account_ref: `${mark} 1210` },
      { source_id: 'zelle', account_ref: `${mark} 1210` },
    ]);

    expect(await zelle(ORG_NEW)).toEqual([expect.objectContaining({ enabled: true, reference_mode: 'optional', reference_label: 'Confirmation #' })]);
    expect((await tenderMappings(ORG_NEW)).map((m) => m.source_id)).toContain(`custom:${String((await zelle(ORG_NEW))[0].id)}`);

    expect(await zelle(ORG_OFF)).toEqual([expect.objectContaining({ enabled: false })]);
    expect(await tenderMappings(ORG_OFF)).toEqual([{ source_id: 'zelle', account_ref: `${mark} 1210` }]);

    const config = (await h.query('SELECT config FROM settings WHERE org_id = $1', [ORG_ON])).rows[0].config as { paymentMethods: { zelle: unknown } };
    expect(config.paymentMethods.zelle).toEqual({ enabled: false });

    // The old destination becomes the type's note, for a converted org and for one whose switch was off; the type is the legacy zelle one.
    for (const orgId of ORGS) {
      expect(await zelle(orgId)).toEqual([expect.objectContaining({ cashier_note: 'pay@shop.test', legacy_method: 'zelle' })]);
    }
  });

  it('is idempotent: running it again leaves a type the owner switched off, and the mappings, alone', async () => {
    await h.query("UPDATE tender_types SET enabled = FALSE WHERE org_id = $1 AND lower(name) = 'zelle'", [ORG_ON]);
    const before = await tenderMappings(ORG_ON);
    await h.query(dataStep());
    expect(await zelle(ORG_ON)).toEqual([expect.objectContaining({ enabled: false })]);
    expect(await zelle(ORG_ON)).toHaveLength(1);
    expect(await tenderMappings(ORG_ON)).toEqual(before);
  });
});

describe('reports group by payment type', () => {
  it('keeps one line for a renamed Zelle type, folding legacy zelle rows in, and a Zelle line where the org has no type', async () => {
    const a = h.as(ORG_ON);
    const typeId = String((await zelle(ORG_ON))[0].id);
    const type = { id: typeId };
    const sale = (payments: Array<Record<string, unknown>>, total: number) =>
      a.createOrder({ items: [], subtotal: total, total, paymentMethod: 'Zelle', payments });
    await sale([{ method: 'custom', amount: 7, tenderTypeId: type.id, tenderName: 'Zelle' }], 7);
    await a.updateTenderType(type.id, { name: `${mark} Zelle - Youth Fund` });
    await sale([{ method: 'custom', amount: 5, tenderTypeId: type.id, tenderName: `${mark} Zelle - Youth Fund` }], 5);
    await sale([{ method: 'zelle', amount: 3 }], 3);
    const range = { from: Date.now() - 60_000, to: Date.now() + 60_000 };
    expect(await a.getPaymentMix(range)).toContainEqual({ method: `${mark} Zelle - Youth Fund`, count: 3, amount: 15 });

    // ORG_NEW's type is removed from play here: with no type holding the legacy method, zelle keeps its own line.
    const b = h.as(ORG_NEW);
    await h.query("UPDATE tender_types SET legacy_method = NULL WHERE org_id = $1", [ORG_NEW]);
    await b.createOrder({ items: [], subtotal: 4, total: 4, paymentMethod: 'zelle', payments: [{ method: 'zelle', amount: 4 }] });
    expect(await b.getPaymentMix(range)).toContainEqual({ method: 'Zelle', count: 1, amount: 4 });
  });
});

describe('an invoice payment in a payment type', () => {
  it('is stored with the type and name, posts to custom:<id>, and is hidden from another org', async () => {
    const a = h.as(ORG_ON);
    const type = await a.createTenderType({ name: `${mark} Venmo`, enabled: true, referenceMode: 'optional', referenceLabel: null });
    const now = Date.now();
    const { invoice } = await a.createInvoice({
      status: 'sent', issueDate: '2026-01-01', dueDate: '2026-01-31', notes: null, actorId: null, nowMs: now,
      source: { kind: 'lines', customerId: null, subtotalCents: 900, taxCents: 0, totalCents: 900, lines: [{ description: 'Work', quantity: 1, unitPriceCents: 900, lineTotalCents: 900 }] },
    });
    const { payment } = await a.recordInvoicePayment({
      invoiceId: invoice.id, method: 'custom', amountCents: 900, reference: 'V-1', tenderTypeId: type.id, tenderName: `${mark} Venmo`,
      registerId: null, drawerSessionId: null, actorId: null, nowMs: now,
    });
    await a.updateTenderType(type.id, { name: `${mark} Venmo Renamed` });

    expect(payment).toMatchObject({ method: 'custom', tenderTypeId: type.id, tenderName: `${mark} Venmo`, reference: 'V-1' });
    const facts = (await a.getJournalFacts(now - 60_000, now + 60_000)).filter((f) => f.kind === 'tender');
    expect(facts).toContainEqual(expect.objectContaining({ ref: `custom:${type.id}`, cents: 900 }));
    expect(await a.deleteTenderType(type.id)).toBe('in_use');
    expect((await h.as(ORG_OFF).getJournalFacts(now - 60_000, now + 60_000)).filter((f) => f.ref === `custom:${type.id}`)).toEqual([]);
  });
});
