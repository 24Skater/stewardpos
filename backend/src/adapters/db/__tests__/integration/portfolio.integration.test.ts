import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { connect, tag, type Harness } from './harness';

/**
 * T-63 end to end: one person in two hosted orgs (and an unlinked row in a third) reads the portfolio. Real
 * routes, the app role underneath, each org read under its own row-level security.
 */
// Repeated sign-ins share the per-IP failure budget; the limiter is tested elsewhere.
const savedLoginLimit = vi.hoisted(() => {
  const saved = process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS;
  process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS = '100';
  return saved;
});

const { default: config } = await import('../../../../config');
const { default: app } = await import('../../../../app');
const { default: db } = await import('../../../../services/database');
const { closeSystemPool } = await import('../../../../services/systemDb');
const { clearHostOrgCache } = await import('../../../../services/platform/access');

const ROOT = 'platform.test';
const mark = tag();
const PASSWORD = 'CorrectHorse1!';
const ORG_A = '00000000-0000-4000-8000-0000000063d1';
const ORG_B = '00000000-0000-4000-8000-0000000063d2';
const ORG_C = '00000000-0000-4000-8000-0000000063d3';
const slug = { [ORG_A]: `a${mark}`, [ORG_B]: `b${mark}`, [ORG_C]: `c${mark}` } as Record<string, string>;
const hostOf = (orgId: string) => `${slug[orgId]}-stewardpos.app.${ROOT}`;
const original = { ...config.platform };
const email = `${mark}-volunteer@example.com`;
const FIGURE_KEYS = ['activeMembers', 'openInvoicesCents', 'openInvoicesCount', 'salesTodayCents', 'salesTodayCount'];

let h: Harness;
let identityId: string;
const userIn: Record<string, string> = {};
const roleOf: Record<string, string> = {};

const signedIn = async (orgId: string) =>
  String((await request(app).post('/api/auth/login').set('Host', hostOf(orgId)).send({ email, password: PASSWORD })).body.data.token);
const portfolio = async () => request(app).get('/api/portfolio').set({ Host: hostOf(ORG_A), Authorization: `Bearer ${await signedIn(ORG_A)}` });

beforeAll(async () => {
  h = await connect();
  Object.assign(config.platform, { rootDomain: ROOT });
  const hash = bcrypt.hashSync(PASSWORD, 4);
  identityId = String((await h.query('INSERT INTO identities (email, password_hash) VALUES ($1, $2) RETURNING id', [email, hash])).rows[0].id);
  for (const orgId of [ORG_A, ORG_B, ORG_C]) {
    await h.query('INSERT INTO organizations (id, name, slug) VALUES ($1, $2, $3)', [orgId, `Org ${slug[orgId]}`, slug[orgId]]);
    // Org C has the person's address on a row that is not linked: it must never appear in their list.
    const isLinked = orgId !== ORG_C;
    const role = await h.query("INSERT INTO roles (org_id, name, system_role, permissions) VALUES ($1, 'Administrator', 'admin', '{}') RETURNING id", [orgId]);
    const user = await h.query(
      "INSERT INTO users (org_id, email, password_hash, name, status, identity_id) VALUES ($1, $2, $3, 'Volunteer', 'active', $4) RETURNING id",
      [orgId, isLinked ? email : `${mark}-other@example.com`, hash, isLinked ? identityId : null]
    );
    await h.query('INSERT INTO user_roles (org_id, user_id, role_id) VALUES ($1, $2, $3)', [orgId, user.rows[0].id, role.rows[0].id]);
    userIn[orgId] = String(user.rows[0].id);
    roleOf[orgId] = String(role.rows[0].id);
  }
}, 30_000);

afterEach(() => clearHostOrgCache());

afterAll(async () => {
  const orgs = [ORG_A, ORG_B, ORG_C];
  for (const table of ['audit_logs', 'user_roles', 'users', 'roles']) {
    await h.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [orgs]);
  }
  await h.query('DELETE FROM organizations WHERE id = ANY($1)', [orgs]);
  await h.query('DELETE FROM identities WHERE id = $1', [identityId]);
  Object.assign(config.platform, original);
  if (savedLoginLimit === undefined) delete process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS;
  else process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS = savedLoginLimit;
  await closeSystemPool();
  await Promise.all([h.close(), db.close()]);
});

describe('GET /api/portfolio', () => {
  it('lists the identity\'s own two orgs with the fixed five figures, and never the unlinked one', async () => {
    const res = await portfolio();

    expect(res.status).toBe(200);
    const cards = res.body.data as { orgId: string; name: string; figures: Record<string, number> | null }[];
    expect(cards.map((c) => c.orgId).sort()).toEqual([ORG_A, ORG_B]);
    expect(cards.every((c) => c.figures && Object.keys(c.figures).sort().join() === FIGURE_KEYS.join())).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain(ORG_C);
  });

  it('matches each org\'s own report', async () => {
    const own = await request(app)
      .get('/api/reports/sales-summary')
      .set({ Host: hostOf(ORG_B), Authorization: `Bearer ${await signedIn(ORG_B)}` });
    const card = ((await portfolio()).body.data as { orgId: string; figures: { salesTodayCount: number; salesTodayCents: number } }[]).find((c) => c.orgId === ORG_B);

    expect(own.status).toBe(200);
    expect(card?.figures.salesTodayCount).toBe(own.body.data.orderCount);
    expect(card?.figures.salesTodayCents).toBe(Math.round(own.body.data.net * 100));
  });

  it('shows no figures for a role without reports, and drops an org once the row is deactivated', async () => {
    await h.query("UPDATE roles SET system_role = NULL, permissions = '{}' WHERE id = $1", [roleOf[ORG_B]]);
    const noReports = ((await portfolio()).body.data as { orgId: string; figures: unknown }[]).find((c) => c.orgId === ORG_B);
    expect(noReports?.figures).toBeNull();

    await h.query("UPDATE users SET status = 'inactive' WHERE id = $1", [userIn[ORG_B]]);
    expect(((await portfolio()).body.data as { orgId: string }[]).map((c) => c.orgId)).toEqual([ORG_A]);
  });
});
