import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import { connect, type Harness } from './harness';
import app from '../../../../app';
import db from '../../../../services/database';
import { forEachOrg } from '../../../../services/jobs';
import { closeSystemPool } from '../../../../services/systemDb';
import { markOverdue } from '../../../../services/invoices';
import { expireLoyaltyPoints } from '../../../../loyalty';
import { sweepStaleEntries } from '../../../../services/timeClock';

/**
 * T-51 against a real Postgres, as the app role: two orgs with different settings. The per-org jobs
 * read each org's own timezone, loyalty cutoff and shift limit; the per-org webhook URL verifies with
 * that org's secret and dedupes per org.
 */
const ORG_A = '00000000-0000-4000-8000-0000000051c1';
const ORG_B = '00000000-0000-4000-8000-0000000051d2';
const ORGS = [ORG_A, ORG_B];
const SECRET = { [ORG_A]: 'whsec_edges_a', [ORG_B]: 'whsec_edges_b' };
const HOUR = 3_600_000;
// 12:00 UTC on 15 June: already the 16th in Auckland, still the 15th in Pago Pago.
const NOW = Date.parse('2030-06-15T12:00:00Z');

let h: Harness;
const users: Record<string, string> = {};
const customers: Record<string, string> = {};
const invoices: Record<string, string> = {};

beforeAll(async () => {
  h = await connect();
  const settings = {
    [ORG_A]: { tz: 'Pacific/Auckland', months: 1, shiftHours: 1 },
    [ORG_B]: { tz: 'Pacific/Pago_Pago', months: 24, shiftHours: 100 },
  };
  for (const orgId of ORGS) {
    const s = settings[orgId as keyof typeof settings];
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2)', [orgId, `edges-${orgId.slice(-4)}`]);
    const config = {
      loyaltyPointsExpireMonths: s.months,
      timeClockMaxShiftHours: s.shiftHours,
      terminalCredentials: { stripeWebhookSecret: SECRET[orgId as keyof typeof SECRET] },
    };
    await h.query(
      `INSERT INTO settings (org_id, store_name, timezone, config, features, providers)
       VALUES ($1, 'Edges', $2, $3, '{"loyalty":true,"timeClock":true}', '{"loyalty":"internal"}')`,
      [orgId, s.tz, JSON.stringify(config)]
    );
    users[orgId] = String((await h.query("INSERT INTO users (org_id, email, password_hash, name, status) VALUES ($1, $2, 'x', 'U', 'active') RETURNING id", [orgId, `${orgId}@example.com`])).rows[0].id);
    customers[orgId] = String((await h.query("INSERT INTO customers (org_id, name) VALUES ($1, 'C') RETURNING id", [orgId])).rows[0].id);
    const program = await h.query("INSERT INTO loyalty_programs (org_id, name) VALUES ($1, 'P') RETURNING id", [orgId]);
    // Last earned six months before NOW: idle past one month, not past twenty-four.
    await h.query(
      "INSERT INTO customer_loyalty (org_id, customer_id, program_id, current_points, last_earn_at) VALUES ($1, $2, $3, 50, $4)",
      [orgId, customers[orgId], program.rows[0].id, new Date(NOW - 180 * 24 * HOUR)]
    );
    invoices[orgId] = String((await h.query(
      "INSERT INTO invoices (org_id, number, status, issue_date, due_date, subtotal_cents, tax_cents, total_cents) VALUES ($1, 1, 'sent', '2030-06-01', '2030-06-15', 100, 0, 100) RETURNING id",
      [orgId]
    )).rows[0].id);
    // Clocked in three hours before NOW and never out.
    await h.query('INSERT INTO time_entries (org_id, user_id, clock_in_at) VALUES ($1, $2, $3)', [orgId, users[orgId], new Date(NOW - 3 * HOUR)]);
  }
}, 30_000);

afterAll(async () => {
  for (const table of ['time_entries', 'outbox_events', 'webhook_events', 'loyalty_transactions', 'customer_loyalty', 'loyalty_programs', 'invoices', 'customers', 'users', 'settings']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [ORGS]);
  }
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
  await closeSystemPool();
  await Promise.all([h.close(), db.close()]);
});

const status = async (table: string, id: string, column = 'status') => String((await h.query(`SELECT ${column} FROM ${table} WHERE id = $1`, [id])).rows[0][column]);

describe('per-org jobs read each org own settings', () => {
  it('marks an invoice overdue only where the org local date has passed its due date', async () => {
    await forEachOrg('invoice-overdue', () => markOverdue(NOW));

    expect(await status('invoices', invoices[ORG_A])).toBe('overdue');
    expect(await status('invoices', invoices[ORG_B])).toBe('sent');
  });

  it('expires loyalty points by each org own cutoff', async () => {
    await forEachOrg('loyalty-expiry', () => expireLoyaltyPoints(NOW));

    const points = async (orgId: string) => Number((await h.query('SELECT current_points FROM customer_loyalty WHERE customer_id = $1', [customers[orgId]])).rows[0].current_points);
    expect(await points(ORG_A)).toBe(0);
    expect(await points(ORG_B)).toBe(50);
  });

  it('closes a forgotten punch by each org own shift limit', async () => {
    await forEachOrg('time-clock-stale', () => sweepStaleEntries(NOW));

    const open = async (orgId: string) => (await h.query('SELECT 1 FROM time_entries WHERE user_id = $1 AND clock_out_at IS NULL', [users[orgId]])).rows.length;
    expect(await open(ORG_A)).toBe(0);
    expect(await open(ORG_B)).toBe(1);
  });
});

describe('per-org webhook URL', () => {
  const body = JSON.stringify({ id: 'evt_edges_1', object: 'event', type: 'payment_intent.succeeded', data: { object: { id: 'pi_edges' } } });
  const post = (path: string, secret: string) => {
    const t = Math.floor(Date.now() / 1000);
    const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
    return request(app).post(path).set('Content-Type', 'application/json').set('stripe-signature', `t=${t},v1=${v1}`).send(body);
  };

  it('dedupes the same provider event id within an org, not across orgs', async () => {
    const firstA = await post(`/api/webhooks/${ORG_A}/stripe`, SECRET[ORG_A]);
    const again = await post(`/api/webhooks/${ORG_A}/stripe`, SECRET[ORG_A]);
    const firstB = await post(`/api/webhooks/${ORG_B}/stripe`, SECRET[ORG_B]);

    expect(firstA.body).toEqual({ received: true });
    expect(again.body).toEqual({ received: true, duplicate: true });
    expect(firstB.body).toEqual({ received: true });
    expect((await h.query('SELECT org_id FROM webhook_events WHERE id = $1 ORDER BY org_id', ['evt_edges_1'])).rows.map((r) => r.org_id)).toEqual(ORGS);
  });

  it('refuses the other org secret, and answers an unknown org like a malformed one', async () => {
    expect((await post(`/api/webhooks/${ORG_A}/stripe`, SECRET[ORG_B])).status).toBe(400);
    const unknown = await post('/api/webhooks/00000000-0000-4000-8000-0000000051ee/stripe', SECRET[ORG_A]);
    const malformed = await post('/api/webhooks/nope/stripe', SECRET[ORG_A]);
    expect([unknown.status, unknown.body]).toEqual([malformed.status, malformed.body]);
    expect(unknown.status).toBe(404);
  });
});
