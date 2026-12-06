import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

/**
 * Portfolio (T-63): one identity with a users row in two orgs; each org has its own figures, held in a fake
 * adapter keyed by the org the call runs in, so a figure read under the wrong org would show up as a wrong number.
 */
const ORG_A = '00000000-0000-4000-8000-0000000063a1';
const ORG_B = '00000000-0000-4000-8000-0000000063b2';
const ORG_C = '00000000-0000-4000-8000-0000000063c3';
const IDENTITY = 'ident-1';
const hostA = 'alpha-stewardpos.app.platform.test';
const hostB = 'bravo-stewardpos.app.platform.test';

const admin = [{ id: 'r1', name: 'Admin', systemRole: 'admin', permissions: {} }];
const noReports = [{ id: 'r3', name: 'Staff', systemRole: 'manager', permissions: { products: { read: true } } }];
const cashier = [{ id: 'r2', name: 'Cashier', systemRole: 'standard', permissions: {} }];

const figuresByOrg: Record<string, { net: number; orders: number; invoices: number[]; members: number }> = {
  [ORG_A]: { net: 120.5, orders: 3, invoices: [1500, 2500], members: 4 },
  [ORG_B]: { net: 9.99, orders: 1, invoices: [], members: 0 },
  [ORG_C]: { net: 777, orders: 7, invoices: [100], members: 7 },
};

type User = { id: string; email: string; name: string; status: string; orgId: string; identityId: string | null; roleIds: string[]; roles: unknown[] };
const users: Record<string, User> = {};
const { currentOrgId } = await import('../../../services/orgContext');
const here = () => figuresByOrg[String(currentOrgId())];
const getUserByEmail = vi.fn(async (email: string) => Object.values(users).find((u) => u.email === email && u.orgId === currentOrgId()) ?? null);
const getUserById = vi.fn(async (id: string) => users[id] ?? null);
const getRegisterById = vi.fn(async () => ({ id: 'reg1', status: 'active' }));
const getSalesTotals = vi.fn(async (..._args: unknown[]) => ({ orderCount: here().orders, gross: here().net, discounts: 0, tax: 0, net: here().net, tips: 0 }));
const getReturnsTotals = vi.fn(async () => ({ refunded: 0, pendingAmount: 0 }));
const getArAging = vi.fn(async (asOf: string) => {
  const cents = here().invoices.reduce((n, c) => n + c, 0);
  return { asOf, buckets: { current: cents, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 }, totalCents: cents, invoiceCount: here().invoices.length, customers: [] };
});
const listSubscriptions = vi.fn(async () => Array.from({ length: here().members }, (_, i) => ({ id: `s${i}` })));
const getSettings = vi.fn(async () => ({ storeName: 'Standalone Store', timezone: 'UTC' }));
vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getUserByEmail, getUserById, getRegisterById, getSalesTotals, getReturnsTotals, getArAging, listSubscriptions, getSettings, listLocationTimezones: async () => [] }) },
}));

const listMembershipsForIdentity = vi.fn();
vi.mock('../../../services/systemDb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/systemDb')>()),
  listMembershipsForIdentity,
  getIdentityAuthState: async () => ({ sessionVersion: 0, mustChangePassword: false }),
  findOrgIdBySlug: async (_a: unknown, slug: string) => ({ alpha: ORG_A, bravo: ORG_B })[slug] ?? null,
}));
const checkEntitlement = vi.fn();
vi.mock('../../../services/platform/entitlements', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/platform/entitlements')>()),
  checkEntitlement,
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const { clearHostOrgCache } = await import('../../../services/platform/access');

const original = { ...config.platform };
const session = (claims: Record<string, unknown> = {}) =>
  jwt.sign({ id: 'ua', email: 'volunteer@example.com', roleIds: ['r1'], orgId: ORG_A, sv: 0, ...claims }, config.jwt.secret, { expiresIn: '1h' });
const asA = (token = session()) => ({ Authorization: `Bearer ${token}`, Host: hostA });
const bare = (token = session()) => ({ Authorization: `Bearer ${token}` });
const portfolio = (headers: Record<string, string> = asA()) => request(app).get('/api/portfolio').set(headers);

beforeEach(() => {
  for (const key of Object.keys(users)) delete users[key];
  users.ua = { id: 'ua', email: 'volunteer@example.com', name: 'Ada', status: 'active', orgId: ORG_A, identityId: IDENTITY, roleIds: ['r1'], roles: admin };
  users.ub = { id: 'ub', email: 'volunteer@example.com', name: 'Ada', status: 'active', orgId: ORG_B, identityId: IDENTITY, roleIds: ['r1'], roles: admin };
  // Someone else's row in org C: never reachable through this identity.
  users.uc = { id: 'uc', email: 'volunteer@example.com', name: 'Other', status: 'active', orgId: ORG_C, identityId: 'someone-else', roleIds: ['r1'], roles: admin };
  listMembershipsForIdentity.mockReset().mockResolvedValue([
    { orgId: ORG_A, userId: 'ua', name: 'Alpha Church', slug: 'alpha' },
    { orgId: ORG_B, userId: 'ub', name: 'Bravo Church', slug: 'bravo' },
  ]);
  checkEntitlement.mockReset().mockResolvedValue({ allow: true, state: 'ACTIVE' });
  config.platform.rootDomain = 'platform.test';
  clearHostOrgCache();
});
afterEach(() => Object.assign(config.platform, original));

describe('GET /api/portfolio (hosted)', () => {
  it('lists only the identity\'s own orgs, each with exactly the fixed shape', async () => {
    const response = await portfolio();

    expect(response.status).toBe(200);
    expect(listMembershipsForIdentity).toHaveBeenCalledWith(expect.anything(), IDENTITY);
    expect(response.body.data).toEqual([
      {
        orgId: ORG_A, name: 'Alpha Church', url: 'https://alpha-stewardpos.app.platform.test', subscriptionState: 'ACTIVE',
        figures: { salesTodayCents: 12050, salesTodayCount: 3, openInvoicesCount: 2, openInvoicesCents: 4000, activeMembers: 4 },
      },
      {
        orgId: ORG_B, name: 'Bravo Church', url: 'https://bravo-stewardpos.app.platform.test', subscriptionState: 'ACTIVE',
        figures: { salesTodayCents: 999, salesTodayCount: 1, openInvoicesCount: 0, openInvoicesCents: 0, activeMembers: 0 },
      },
    ]);
    expect(JSON.stringify(response.body)).not.toContain(ORG_C);
  });

  it('shows the same numbers as each org\'s own reports', async () => {
    const card = (await portfolio()).body.data[1];
    const own = { Authorization: `Bearer ${session({ id: 'ub', orgId: ORG_B })}`, Host: hostB };
    const sales = await request(app).get('/api/reports/sales-summary').set(own);
    const aging = await request(app).get('/api/reports/ar-aging').set(own);

    expect(sales.status).toBe(200);
    expect(Math.round(sales.body.data.net * 100)).toBe(card.figures.salesTodayCents);
    expect(sales.body.data.orderCount).toBe(card.figures.salesTodayCount);
    expect(Math.round(aging.body.data.total * 100)).toBe(card.figures.openInvoicesCents);
  });

  it('leaves out an org whose row is inactive, unlinked, till-only or taken over by another identity', async () => {
    users.ub.status = 'inactive';
    expect((await portfolio()).body.data.map((c: { orgId: string }) => c.orgId)).toEqual([ORG_A]);
    users.ub.status = 'active';
    users.ub.identityId = 'someone-else';
    expect((await portfolio()).body.data).toHaveLength(1);
    users.ub.identityId = IDENTITY;
    users.ub.roles = cashier;
    expect((await portfolio()).body.data).toHaveLength(1);
  });

  it('shows the card with no figures for a role without reports', async () => {
    users.ub.roles = noReports;
    const response = await portfolio();

    expect(response.body.data[1]).toEqual({
      orgId: ORG_B, name: 'Bravo Church', url: 'https://bravo-stewardpos.app.platform.test', subscriptionState: 'ACTIVE', figures: null,
    });
    expect(response.body.data[0].figures).not.toBeNull();
  });

  it.each([
    ['revoked', 'REVOKED'],
    ['not_subscribed', 'NOT_SUBSCRIBED'],
  ])('shows an org with a %s entitlement with its state and no figures', async (reason, state) => {
    checkEntitlement.mockImplementation(async (orgId: string) => (orgId === ORG_B ? { allow: false, reason } : { allow: true, state: 'GRACE' }));
    const response = await portfolio();

    expect(response.body.data[0]).toMatchObject({ subscriptionState: 'GRACE' });
    expect(response.body.data[1]).toMatchObject({ orgId: ORG_B, subscriptionState: state, figures: null });
  });

  it('leaves out an org whose read fails, and keeps the rest', async () => {
    getSalesTotals.mockImplementationOnce(async () => {
      throw new Error('boom');
    });
    const response = await portfolio();

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
  });

  it('leaves out an org that does not answer within the time limit', async () => {
    getSalesTotals.mockImplementationOnce(() => new Promise(() => undefined));
    const response = await portfolio();

    expect(response.body.data).toHaveLength(1);
  }, 10_000);

  it('refuses a till session, and answers 404 for an unlinked account', async () => {
    expect((await portfolio(asA(session({ registerId: 'reg1' })))).status).toBe(403);
    users.ua.identityId = null;
    expect((await portfolio()).status).toBe(404);
    expect(listMembershipsForIdentity).not.toHaveBeenCalled();
  });

  it('needs a session', async () => {
    expect((await request(app).get('/api/portfolio').set('Host', hostA)).status).toBe(401);
  });

  it('reads the orgs from the caller\'s identity, never from the request', async () => {
    await request(app).get(`/api/portfolio?orgId=${ORG_C}&identityId=other`).set(asA());
    expect(listMembershipsForIdentity).toHaveBeenCalledWith(expect.anything(), IDENTITY);
  });
});

describe('GET /api/portfolio (standalone)', () => {
  beforeEach(() => {
    config.platform.rootDomain = undefined;
    config.platform.consoleUrl = undefined;
    checkEntitlement.mockResolvedValue({ allow: true, state: null });
  });

  it('shows one card for the current org without consulting memberships', async () => {
    const response = await portfolio(bare());

    expect(response.status).toBe(200);
    expect(listMembershipsForIdentity).not.toHaveBeenCalled();
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0]).toMatchObject({ name: 'Standalone Store', url: null, subscriptionState: null });
    expect(response.body.data[0].figures.salesTodayCount).toBe(3);
  });

  it('shows no figures to a role without reports', async () => {
    users.ua.roles = noReports;
    expect((await portfolio(bare())).body.data[0].figures).toBeNull();
  });

  it('refuses a till session', async () => {
    expect((await portfolio(bare(session({ registerId: 'reg1' })))).status).toBe(403);
  });
});
