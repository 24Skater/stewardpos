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
const org: { email: string; token: string; product: string; order: string }[] = [];

beforeAll(async () => {
  h = await connect();
  const hash = bcrypt.hashSync(PASSWORD, 4);
  for (const [i, orgId] of ORGS.entries()) {
    const email = `${mark}-${i}@example.com`;
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $2)', [orgId, `${mark}-${i}`]);
    // The harness owner session acts as the default org, so each row names its org explicitly.
    const role = await h.query("INSERT INTO roles (org_id, name, system_role, permissions) VALUES ($1, 'Administrator', 'admin', '{}') RETURNING id", [orgId]);
    const user = await h.query("INSERT INTO users (org_id, email, password_hash, name, status) VALUES ($1, $2, $3, 'Admin', 'active') RETURNING id", [orgId, email, hash]);
    await h.query('INSERT INTO user_roles (org_id, user_id, role_id) VALUES ($1, $2, $3)', [orgId, user.rows[0].id, role.rows[0].id]);
    const product = await h.query("INSERT INTO products (org_id, name, base_price_cents, category, description) VALUES ($1, $2, 100, 'c', $3) RETURNING id", [orgId, `${mark}-product-${i}`, mark]);
    const order = await h.query("INSERT INTO orders (org_id, subtotal_cents, total_cents, payment_method) VALUES ($1, 100, 100, 'cash') RETURNING id", [orgId]);
    await h.query('INSERT INTO settings (org_id, store_name) VALUES ($1, $2)', [orgId, `${mark}-store-${i}`]);

    const login = await request(app).post('/api/auth/login').send({ email, password: PASSWORD });
    expect(login.status).toBe(200);
    org.push({ email, token: login.body.data.token, product: String(product.rows[0].id), order: String(order.rows[0].id) });
  }
}, 30_000);

afterAll(async () => {
  for (const table of ['user_roles', 'orders', 'products', 'settings', 'users', 'roles', 'audit_logs']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [ORGS]);
  }
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [ORGS]);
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
});
