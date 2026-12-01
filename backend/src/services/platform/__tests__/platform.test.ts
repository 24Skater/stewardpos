import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

const provisionOrg = vi.fn();
vi.mock('../../orgProvisioning', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../orgProvisioning')>()),
  provisionOrg,
}));
vi.mock('../../database', () => ({ default: { getAdapter: () => ({}) } }));

const { default: config } = await import('../../../config');
const { extractTenantSlug, isHosted } = await import('../domain');
const { isPlatformRequest } = await import('../serviceToken');
const { checkEntitlement, resetPlatformClient } = await import('../entitlements');
const { default: app } = await import('../../../app');

const TOKEN = 'stw_svc_pos_test-secret';
const ORG = '22222222-2222-4222-8222-222222222222';
const body = { orgId: ORG, slug: 'grace', organizationName: 'Grace Church', ownerEmail: 'pastor@example.com' };
const original = { ...config.platform };

beforeEach(() => {
  provisionOrg.mockReset();
  resetPlatformClient(undefined);
});
afterEach(() => {
  Object.assign(config.platform, original);
});

describe('host derivation', () => {
  beforeEach(() => {
    config.platform.rootDomain = 'Example.test';
  });

  it('reads the slug from {slug}-stewardpos.app.<root>, any case, any port', () => {
    expect(extractTenantSlug('grace-stewardpos.app.example.test')).toBe('grace');
    expect(extractTenantSlug('Grace-StewardPOS.app.example.test:8443')).toBe('grace');
    expect(extractTenantSlug('big-grace-stewardpos.app.example.test')).toBe('big-grace');
  });

  it('rejects other apps, other roots and non-tenant hosts', () => {
    expect(extractTenantSlug('grace-stewardtable.app.example.test')).toBeNull();
    expect(extractTenantSlug('grace-stewardpos.app.other.test')).toBeNull();
    expect(extractTenantSlug('stewardpos.app.example.test')).toBeNull();
    expect(extractTenantSlug('localhost:3000')).toBeNull();
    expect(extractTenantSlug(undefined)).toBeNull();
  });

  it('is standalone, and hosted-agnostic, when nothing is configured', () => {
    config.platform.rootDomain = undefined;
    expect(isHosted()).toBe(false);
    expect(extractTenantSlug('grace-stewardpos.app.example.test')).toBeNull();
  });
});

describe('service token', () => {
  beforeEach(() => {
    config.platform.serviceToken = TOKEN;
  });

  it('accepts only this app\'s exact bearer token', () => {
    expect(isPlatformRequest(`Bearer ${TOKEN}`)).toBe(true);
    expect(isPlatformRequest(`bearer ${TOKEN}`)).toBe(true);
    expect(isPlatformRequest(`Bearer ${TOKEN}x`)).toBe(false);
    expect(isPlatformRequest('Bearer stw_svc_table_test-secret')).toBe(false);
    expect(isPlatformRequest(TOKEN)).toBe(false);
    expect(isPlatformRequest(undefined)).toBe(false);
  });

  it('refuses everything when unconfigured, or configured with another app\'s token', () => {
    config.platform.serviceToken = undefined;
    expect(isPlatformRequest(`Bearer ${TOKEN}`)).toBe(false);
    config.platform.serviceToken = 'stw_svc_table_x';
    expect(isPlatformRequest('Bearer stw_svc_table_x')).toBe(false);
  });
});

describe('POST /api/internal/provision', () => {
  const post = (auth: string | null, payload: unknown = body) => {
    const req = request(app).post('/api/internal/provision');
    return (auth ? req.set('Authorization', auth) : req).send(payload as object);
  };

  beforeEach(() => {
    config.platform.serviceToken = TOKEN;
    config.platform.rootDomain = 'example.test';
  });

  it('rejects a missing or wrong token before looking at the body', async () => {
    expect((await post(null)).status).toBe(401);
    expect((await post('Bearer stw_svc_pos_wrong')).status).toBe(401);
    expect(provisionOrg).not.toHaveBeenCalled();
  });

  it('is 404 on a standalone install', async () => {
    config.platform.rootDomain = undefined;
    const res = await post(`Bearer ${TOKEN}`);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('not_hosted');
  });

  it('is 400 for a malformed body', async () => {
    expect((await post(`Bearer ${TOKEN}`, { ...body, orgId: 'nope' })).status).toBe(400);
    expect(provisionOrg).not.toHaveBeenCalled();
  });

  it('answers the console contract: 201 on create, 200 on replay', async () => {
    provisionOrg.mockResolvedValueOnce({ ok: true, created: true });
    const created = await post(`Bearer ${TOKEN}`);
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ state: 'ready', orgId: ORG, created: true });

    provisionOrg.mockResolvedValueOnce({ ok: true, created: false });
    expect((await post(`Bearer ${TOKEN}`)).status).toBe(200);
  });

  it('passes through a permanent failure as a 4xx and a crash as a retryable 500', async () => {
    provisionOrg.mockResolvedValueOnce({ ok: false, status: 409, error: 'slug_taken' });
    expect((await post(`Bearer ${TOKEN}`)).status).toBe(409);
    provisionOrg.mockRejectedValueOnce(new Error('db down'));
    expect((await post(`Bearer ${TOKEN}`)).status).toBe(500);
  });
});

describe('entitlement states', () => {
  const clientIn = (state: string | undefined) =>
    ({ getState: vi.fn().mockResolvedValue(state) }) as unknown as import('../client').PlatformClient;

  it('allows everything when the platform is not configured', async () => {
    expect(await checkEntitlement(ORG, true)).toEqual({ allow: true, state: null });
  });

  it.each([
    ['ACTIVE', true, { allow: true, state: 'ACTIVE' }],
    ['GRACE', true, { allow: true, state: 'GRACE' }],
    ['READ_ONLY', false, { allow: true, state: 'READ_ONLY' }],
    ['READ_ONLY', true, { allow: false, reason: 'read_only' }],
    ['REVOKED', false, { allow: false, reason: 'revoked' }],
    [undefined, false, { allow: false, reason: 'not_subscribed' }],
  ])('%s, mutation=%s', async (state, isMutation, expected) => {
    resetPlatformClient(clientIn(state));
    expect(await checkEntitlement(ORG, isMutation)).toEqual(expected);
  });

  it('fails open when the console is unreachable and nothing is cached', async () => {
    resetPlatformClient({ getState: vi.fn().mockRejectedValue(new Error('down')) } as never);
    expect(await checkEntitlement(ORG, true)).toEqual({ allow: true, state: null });
  });
});

describe('read-only exemptions', () => {
  const req = (method: string, originalUrl: string) => ({ method, originalUrl }) as never;
  const clientIn = (state: string) => ({ getState: vi.fn().mockResolvedValue(state) }) as never;

  it('lets a read-only org sign out, refresh and change its password, and nothing else', async () => {
    const { assertEntitled } = await import('../access');
    resetPlatformClient(clientIn('READ_ONLY'));
    for (const path of ['/api/auth/logout', '/api/auth/refresh', '/api/auth/password']) {
      await expect(assertEntitled(req('POST', path), ORG)).resolves.toBeUndefined();
    }
    await expect(assertEntitled(req('POST', '/api/auth/till/assume'), ORG)).rejects.toThrow(/read-only/);
    await expect(assertEntitled(req('POST', '/api/orders'), ORG)).rejects.toThrow(/read-only/);
  });
});

describe('register token with no orgId claim', () => {
  const registerToken = () =>
    jwt.sign({ id: 'r1', email: 'register:r1', roleIds: [], registerPrincipal: true }, config.jwt.secret, {
      expiresIn: '1h',
    });

  it('is refused when hosted, so it cannot land in the default org', async () => {
    config.platform.consoleUrl = 'https://console.example.test';
    const res = await request(app).get('/api/products').set('Authorization', `Bearer ${registerToken()}`);
    expect(res.status).toBe(401);
  });
});
