import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { connect, tag, type Harness } from './harness';
import app from '../../../../app';
import db from '../../../../services/database';
import { closeSystemPool } from '../../../../services/systemDb';

/**
 * T-50 end to end: two orgs, two administrators, real logins, real routes, the app role underneath.
 * Neither admin can read the other org's products, orders or settings through the API.
 */
const ORGS = ['00000000-0000-4000-8000-0000000051a1', '00000000-0000-4000-8000-0000000051b2'];
const mark = tag();
const PASSWORD = 'CorrectHorse1!';

let h: Harness;
const org: { email: string; token: string; product: string; order: string; customer: string }[] = [];

beforeAll(async () => {
  h = await connect();
  const hash = bcrypt.hashSync(PASSWORD, 4);
  for (const [i, orgId] of ORGS.entries()) {
    const email = `${mark}-${i}@example.com`;
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2)', [orgId, `${mark}-${i}`]);
    // The harness owner session acts as the default org, so each row names its org explicitly.
    const role = await h.query("INSERT INTO roles (org_id, name, system_role, permissions) VALUES ($1, 'Administrator', 'admin', '{}') RETURNING id", [orgId]);
    // Sign-in reads the identity (T-62b), so each admin gets one, linked as the app links it.
    const identity = await h.query('INSERT INTO identities (email, password_hash) VALUES ($1, $2) RETURNING id', [email, hash]);
    const user = await h.query(
      "INSERT INTO users (org_id, email, password_hash, name, status, identity_id) VALUES ($1, $2, $3, 'Admin', 'active', $4) RETURNING id",
      [orgId, email, hash, identity.rows[0].id]
    );
    await h.query('INSERT INTO user_roles (org_id, user_id, role_id) VALUES ($1, $2, $3)', [orgId, user.rows[0].id, role.rows[0].id]);
    const product = await h.query("INSERT INTO products (org_id, name, base_price_cents, category, description) VALUES ($1, $2, 100, 'c', $3) RETURNING id", [orgId, `${mark}-product-${i}`, mark]);
    const order = await h.query("INSERT INTO orders (org_id, subtotal_cents, total_cents, payment_method) VALUES ($1, 100, 100, 'cash') RETURNING id", [orgId]);
    await h.query('INSERT INTO settings (org_id, store_name) VALUES ($1, $2)', [orgId, `${mark}-store-${i}`]);
    const customer = await h.query("INSERT INTO customers (org_id, name) VALUES ($1, 'Same') RETURNING id", [orgId]);

    const login = await request(app).post('/api/auth/login').send({ email, password: PASSWORD });
    expect(login.status).toBe(200);
    org.push({
      email,
      token: login.body.data.token,
      product: String(product.rows[0].id),
      order: String(order.rows[0].id),
      customer: String(customer.rows[0].id),
    });
  }
}, 30_000);

afterAll(async () => {
  for (const table of ['audit_logs', 'outbox_events', 'user_roles', 'invoice_lines', 'invoices', 'invoice_counters', 'orders', 'products', 'customers', 'settings', 'users', 'roles']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [ORGS]);
  }
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
  await h.query('DELETE FROM identities WHERE email = ANY($1)', [org.map((o) => o.email)]);
  await closeSystemPool();
  await Promise.all([h.close(), db.close()]);
});

const get = (i: number, path: string) => request(app).get(path).set('Authorization', `Bearer ${org[i].token}`);

describe('two orgs through the HTTP API', () => {
  it('lists only the caller\'s products', async () => {
    for (const i of [0, 1]) {
      const list = await get(i, `/api/products?q=${mark}`);
      expect(list.status).toBe(200);
      const names = (list.body.data as { name: string }[]).map((p) => p.name);
      expect(names).toContain(`${mark}-product-${i}`);
      expect(names).not.toContain(`${mark}-product-${1 - i}`);
    }
  });

  it('answers 404 for the other org\'s product and order, and 200 for its own', async () => {
    for (const i of [0, 1]) {
      expect((await get(i, `/api/products/${org[i].product}`)).status).toBe(200);
      expect((await get(i, `/api/products/${org[1 - i].product}`)).status).toBe(404);
      expect((await get(i, `/api/orders/${org[i].order}`)).status).toBe(200);
      expect((await get(i, `/api/orders/${org[1 - i].order}`)).status).toBe(404);
      const orders = ((await get(i, '/api/orders')).body.data as { id: string }[]).map((o) => o.id);
      expect(orders).not.toContain(org[1 - i].order);
    }
  });

  it('returns each org its own settings', async () => {
    for (const i of [0, 1]) {
      const settings = await get(i, '/api/admin/settings');
      expect(settings.status).toBe(200);
      expect(settings.body.data.storeName).toBe(`${mark}-store-${i}`);
    }
  });

  it("refuses an invoice for the other org's customer as not found, which a foreign key alone would accept", async () => {
    const invoice = (customer: string) =>
      request(app)
        .post('/api/invoices')
        .set('Authorization', `Bearer ${org[0].token}`)
        .send({ customerId: customer, items: [{ productId: org[0].product, quantity: 1 }] });

    const foreign = await invoice(org[1].customer);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error).toMatch(/Customer/);
    const own = await invoice(org[0].customer);
    expect(own.body.error ?? '').not.toMatch(/Customer/);
  });
});
