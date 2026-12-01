import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { AddressInfo } from 'net';
import type { Server } from 'http';

/**
 * Customer display routes with the real services and the adapter mocked (pricing mocked too: it has
 * its own suites). The rules under test: the display token reaches only the stream and the tip, a tip
 * needs tips on and a touch display, streams are per register, and a closed stream is cleaned up.
 */
const ORG = '00000000-0000-0000-0000-000000000001';
const REG_ID = '11111111-1111-4111-8111-111111111111';
const DISP_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_REG = '33333333-3333-4333-8333-333333333333';
const REGISTER = { id: REG_ID, orgId: ORG, displayCode: 'R1', status: 'active', registerNumber: 1, allowOpenPrice: false };

const a = {
  getUserByEmail: vi.fn(), getSettings: vi.fn(), getRegisters: vi.fn(), getCustomerDisplay: vi.fn(), getRegisterById: vi.fn(), createAuditLog: vi.fn(),
  getApiKeyByPrefix: vi.fn(), getRegisterCredentialsByTokenPrefix: vi.fn(),
  findCustomerDisplaysByTokenPrefix: vi.fn(), findCustomerDisplaysByPairingPrefix: vi.fn(),
  redeemCustomerDisplay: vi.fn(), listCustomerDisplays: vi.fn(), createCustomerDisplay: vi.fn(),
  setCustomerDisplayTouch: vi.fn(), revokeCustomerDisplay: vi.fn(),
};
vi.mock('../../../services/database', () => ({ default: { getAdapter: () => a } }));

vi.mock('../../../services/cartPricing', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  priceCart: async (items: unknown[], _d: unknown, _a: unknown, options: { tip?: { presetBps?: number; amountCents?: number } }) => {
    const tip = options.tip?.presetBps ? Math.round((1000 * options.tip.presetBps) / 10000) : options.tip?.amountCents ?? 0;
    return {
      items: items.map(() => ({ nameSnapshot: 'Mug', quantity: 1, lineTotal: 10 })),
      subtotal: 10, discountTotal: 0, taxTotal: 1, tip: tip / 100, total: 11 + tip / 100, netSalesCents: 1000,
    };
  },
}));

// A paired till's token is proven in the registerEnrolment suites; here it only has to name a register.
const verifyTillToken = vi.fn();
vi.mock('../../../services/registerEnrolment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/registerEnrolment')>();
  return { ...actual, verifyDeviceToken: (...args: Parameters<typeof actual.verifyDeviceToken>) => verifyTillToken(...args) ?? actual.verifyDeviceToken(...args) };
});

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const hub = await import('../../../services/displayHub');

const TOKEN = 'sdt_abcd1234_' + 'f'.repeat(64);
const display = (over: Record<string, unknown> = {}) => ({
  id: DISP_ID, orgId: ORG, registerId: REGISTER.id, isTouch: true, pairingCodePrefix: 'ABCD', pairingCodeHash: '',
  pairingExpiresAt: Date.now() + 60_000, tokenPrefix: 'sdt_abcd1234', tokenHash: bcrypt.hashSync(TOKEN, 4),
  enrolledAt: Date.now(), createdBy: null, createdAt: Date.now(), revokedAt: null, ...over,
});

const userToken = () => jwt.sign({ id: 'u1', email: 'cashier@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' });
const asUser = (permissions: Record<string, unknown>) =>
  a.getUserByEmail.mockResolvedValue({
    id: 'u1', email: 'cashier@example.com', status: 'active', roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Role', systemRole: 'standard', permissions }],
  });
const CART = { items: [{ productId: 'p1', quantity: 1 }] };
const putCart = (body: object = CART) =>
  request(app).put('/api/display/cart').set('Authorization', `Bearer ${userToken()}`).set('X-Register-Id', REGISTER.id).send(body);
const tip = (body: object, token: string = TOKEN) => request(app).post('/api/display/tip').set('X-Display-Token', token).send(body);

beforeEach(() => {
  hub.resetDisplayHub();
  for (const fn of Object.values(a)) fn.mockReset();
  a.getSettings.mockResolvedValue({ storeName: 'Shop', features: { customerDisplay: true, tips: true }, config: { tipPresetsBps: [1500, 2000] } });
  verifyTillToken.mockReset();
  a.getRegisterById.mockResolvedValue(REGISTER);
  a.getRegisters.mockResolvedValue([REGISTER]);
  a.getCustomerDisplay.mockResolvedValue(display());
  a.findCustomerDisplaysByTokenPrefix.mockResolvedValue([display()]);
  a.getApiKeyByPrefix.mockResolvedValue(null);
  a.getRegisterCredentialsByTokenPrefix.mockResolvedValue([]);
  asUser({ orders: { read: true, write: true } });
});

describe('the display token', () => {
  const routes: Array<[string, string]> = [
    ['get', '/api/products'],
    ['get', '/api/registers'],
    ['get', '/api/admin/settings'],
    ['post', '/api/orders'],
    ['put', '/api/display/cart'],
    ['get', '/api/display/tip'],
    ['get', '/api/display/devices'],
    ['post', '/api/display/devices'],
    ['post', '/api/registers/reg-1/heartbeat'],
  ];
  const carriers: Array<[string, (r: request.Test) => request.Test]> = [
    ['X-Display-Token', (r) => r.set('X-Display-Token', TOKEN)],
    ['bearer', (r) => r.set('Authorization', `Bearer ${TOKEN}`)],
    ['X-Register-Token', (r) => r.set('X-Register-Token', TOKEN)],
    ['X-Api-Key', (r) => r.set('X-Api-Key', TOKEN)],
  ];

  for (const [method, path] of routes) {
    for (const [name, carry] of carriers) {
      it(`is rejected by ${method.toUpperCase()} ${path} when sent as ${name}`, async () => {
        const res = await carry((request(app) as unknown as Record<string, (p: string) => request.Test>)[method](path));
        expect(res.status).toBe(401);
      });
    }
  }

  it('is refused on the stream and tip when missing, unknown, revoked or of a retired register', async () => {
    expect((await request(app).post('/api/display/tip').send({ presetBps: 1500 })).status).toBe(401);
    expect((await tip({ presetBps: 1500 }, 'sdt_zzzz0000_nope')).status).toBe(401);

    a.findCustomerDisplaysByTokenPrefix.mockResolvedValue([display({ revokedAt: Date.now() })]);
    expect((await tip({ presetBps: 1500 })).status).toBe(401);

    a.findCustomerDisplaysByTokenPrefix.mockResolvedValue([display()]);
    a.getRegisterById.mockResolvedValue({ ...REGISTER, status: 'retired' });
    expect((await tip({ presetBps: 1500 })).status).toBe(401);
  });

  it('is not honoured while the feature switch is off', async () => {
    a.getSettings.mockResolvedValue({ features: {} });
    expect((await tip({ presetBps: 1500 })).status).toBe(403);
  });
});

describe('tips from the display', () => {
  it('are refused when there is no open sale', async () => {
    expect((await tip({ presetBps: 1500 })).status).toBe(409);
  });

  it('are refused when tips are off', async () => {
    a.getSettings.mockResolvedValue({ features: { customerDisplay: true } });
    await putCart();
    const res = await tip({ presetBps: 1500 });
    expect(res.status).toBe(400);
  });

  it('are refused when the display is not a touch screen, and the register sees no tip', async () => {
    a.findCustomerDisplaysByTokenPrefix.mockResolvedValue([display({ isTouch: false })]);
    await putCart();
    expect((await tip({ presetBps: 1500 })).status).toBe(403);
    const res = await request(app).get('/api/display/tip').set('Authorization', `Bearer ${userToken()}`).set('X-Register-Id', REGISTER.id);
    expect(res.body.data.tip).toBeNull();
  });

  it('are validated against the presets and the sale, then handed to the register', async () => {
    await putCart();
    expect((await tip({ presetBps: 999 })).status).toBe(400);
    expect((await tip({ amountCents: 5000 })).status).toBe(400);
    expect((await tip({ presetBps: 1500, amountCents: 5 })).status).toBe(400);
    expect((await tip({ presetBps: 1500, extra: true })).status).toBe(400);

    const ok = await tip({ presetBps: 2000 });
    expect(ok.status).toBe(200);
    const mine = await request(app).get('/api/display/tip').set('Authorization', `Bearer ${userToken()}`).set('X-Register-Id', REGISTER.id);
    expect(mine.body.data.tip).toEqual({ presetBps: 2000 });
  });
});

describe('the register pushing a cart', () => {
  it('returns the server-priced view and ignores a client total', async () => {
    const res = await putCart({ ...CART, total: 1, totalCents: 1, subtotalCents: 1 });
    expect(res.status).toBe(200);
    expect(res.body.data.view).toMatchObject({ totalCents: 1100, taxCents: 100, tipPrompt: null });
  });

  it('needs an orders:write session', async () => {
    asUser({ orders: { read: true } });
    expect((await putCart()).status).toBe(403);
    expect((await request(app).put('/api/display/cart').send(CART)).status).toBe(401);
  });
});

describe('which register a cart belongs to', () => {
  const second = { ...REGISTER, id: OTHER_REG, registerNumber: 2 };
  const tipOf = async (id: string) => hub.currentTip({ orgId: ORG, registerId: id });

  it('refuses to guess among several active registers, and never believes a bare X-Register-Id', async () => {
    a.getRegisters.mockResolvedValue([REGISTER, second]);
    const res = await putCart();
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('Pair this till');
    expect(hub.subscriberCount({ orgId: ORG, registerId: OTHER_REG })).toBe(0);
  });

  it('falls back to the only active register, whatever the header names', async () => {
    const res = await request(app).put('/api/display/cart').set('Authorization', `Bearer ${userToken()}`).set('X-Register-Id', OTHER_REG).send(CART);
    expect(res.status).toBe(200);
    await hub.setTip({ orgId: ORG, registerId: REG_ID }, { presetBps: 1500 });
    expect(await tipOf(REG_ID)).toEqual({ presetBps: 1500 });
    expect(await tipOf(OTHER_REG)).toBeNull();
  });

  it('uses the verified register token when one is sent', async () => {
    a.getRegisters.mockResolvedValue([REGISTER, second]);
    verifyTillToken.mockResolvedValue({ register: second, credentialId: 'c1' });
    const res = await putCart().set('X-Register-Token', 'srt_aaaa1111_x');
    expect(res.status).toBe(200);
    await hub.setTip({ orgId: ORG, registerId: OTHER_REG }, { presetBps: 2000 });
    expect(await tipOf(OTHER_REG)).toEqual({ presetBps: 2000 });
    expect(await tipOf(REG_ID)).toBeNull();
  });

  it('rejects a bad register token outright and applies the same rule to reading the tip', async () => {
    verifyTillToken.mockResolvedValue('invalid');
    expect((await putCart().set('X-Register-Token', 'srt_bad')).status).toBe(401);

    verifyTillToken.mockReset();
    a.getRegisters.mockResolvedValue([REGISTER, second]);
    const res = await request(app).get('/api/display/tip').set('Authorization', `Bearer ${userToken()}`).set('X-Register-Id', REG_ID);
    expect(res.status).toBe(400);
  });

  it('keeps GET /tip behind the feature switch', async () => {
    a.getSettings.mockResolvedValue({ features: {} });
    const res = await request(app).get('/api/display/tip').set('Authorization', `Bearer ${userToken()}`);
    expect(res.status).toBe(403);
  });
});

describe('input and audit', () => {
  it('answers 400 for ids that are not ids, instead of a database cast error', async () => {
    asUser({ registers: { read: true, write: true } });
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${userToken()}`);
    expect((await auth(request(app).get('/api/display/devices?registerId=nope'))).status).toBe(400);
    expect((await auth(request(app).post('/api/display/devices')).send({ registerId: "x' OR 1=1" })).status).toBe(400);
    expect((await auth(request(app).patch('/api/display/devices/not-an-id')).send({ isTouch: true })).status).toBe(400);
    expect((await auth(request(app).delete('/api/display/devices/not-an-id'))).status).toBe(400);
  });

  it('audits a pairing with no user', async () => {
    a.findCustomerDisplaysByPairingPrefix.mockResolvedValue([display({ tokenPrefix: null, tokenHash: null, enrolledAt: null, pairingCodeHash: bcrypt.hashSync('ABCD2345', 4) })]);
    a.redeemCustomerDisplay.mockImplementation(async () => display());
    expect((await request(app).post('/api/display/pair').send({ code: 'ABCD2345' })).status).toBe(201);
    expect(a.createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'update', entity: 'customer_display', entityId: DISP_ID, userId: null }));
  });
});

describe('pairing and admin', () => {
  it('redeems a code once into a token and never returns hashes', async () => {
    const code = 'ABCD2345';
    a.findCustomerDisplaysByPairingPrefix.mockResolvedValue([display({ tokenPrefix: null, tokenHash: null, enrolledAt: null, pairingCodeHash: bcrypt.hashSync(code, 4) })]);
    a.redeemCustomerDisplay.mockImplementation(async () => display());
    const res = await request(app).post('/api/display/pair').send({ code: 'abcd-2345' });
    expect(res.status).toBe(201);
    expect(res.body.data.token).toMatch(/^sdt_[0-9a-f]{8}_[0-9a-f]{64}$/);
    expect(JSON.stringify(res.body)).not.toContain('Hash');

    a.findCustomerDisplaysByPairingPrefix.mockResolvedValue([display({ enrolledAt: Date.now(), pairingCodeHash: bcrypt.hashSync(code, 4) })]);
    expect((await request(app).post('/api/display/pair').send({ code })).status).toBe(401);
    a.findCustomerDisplaysByPairingPrefix.mockResolvedValue([]);
    expect((await request(app).post('/api/display/pair').send({ code: 'WXYZ2345' })).status).toBe(401);
  });

  it('lets a registers:write admin create, switch and revoke, scoped to the caller org', async () => {
    asUser({ registers: { read: true, write: true } });
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${userToken()}`);
    a.createCustomerDisplay.mockResolvedValue(display({ tokenHash: null, enrolledAt: null }));
    const created = await auth(request(app).post('/api/display/devices')).send({ registerId: REGISTER.id, isTouch: true });
    expect(created.status).toBe(201);
    expect(created.body.data.formattedCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    expect(a.createCustomerDisplay).toHaveBeenCalledWith(expect.objectContaining({ orgId: ORG, registerId: REGISTER.id, isTouch: true }));

    a.setCustomerDisplayTouch.mockResolvedValue(display({ isTouch: false }));
    const patched = await auth(request(app).patch(`/api/display/devices/${DISP_ID}`)).send({ isTouch: false });
    expect(patched.body.data.isTouch).toBe(false);
    expect(a.setCustomerDisplayTouch).toHaveBeenCalledWith(ORG, DISP_ID, false);

    a.revokeCustomerDisplay.mockResolvedValue(display({ revokedAt: Date.now() }));
    expect((await auth(request(app).delete(`/api/display/devices/${DISP_ID}`))).status).toBe(200);
    expect(a.revokeCustomerDisplay).toHaveBeenCalledWith(ORG, DISP_ID, 'u1', expect.any(Number));

    a.getRegisterById.mockResolvedValue({ ...REGISTER, orgId: 'someone-else' });
    expect((await auth(request(app).post('/api/display/devices')).send({ registerId: OTHER_REG })).status).toBe(404);
  });

  it('forbids device management without registers:write', async () => {
    asUser({ orders: { read: true, write: true } });
    const res = await request(app).post('/api/display/devices').set('Authorization', `Bearer ${userToken()}`).send({ registerId: REGISTER.id });
    expect(res.status).toBe(403);
  });
});

describe('the stream', () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => {
    server.closeAllConnections();
    server.close();
  });

  /** Reads SSE `data:` frames off a response until `count` have arrived. */
  async function frames(res: Response, count: number): Promise<Array<Record<string, unknown>>> {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const out: Array<Record<string, unknown>> = [];
    let buffer = '';
    while (out.length < count) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value);
      for (const part of buffer.split('\n\n').slice(0, -1)) {
        if (part.startsWith('data: ')) out.push(JSON.parse(part.slice(6)));
      }
      buffer = buffer.slice(buffer.lastIndexOf('\n\n') + 2);
    }
    reader.releaseLock();
    return out;
  }

  it('sends idle first, then the cart when the register changes it, and cleans up on close', async () => {
    const controller = new AbortController();
    const res = await fetch(`${base}/api/display/stream`, { headers: { 'X-Display-Token': TOKEN }, signal: controller.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(hub.subscriberCount({ orgId: ORG, registerId: REGISTER.id })).toBe(1);

    const reader = res.body!.getReader();
    const read = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).replace(/^data: /, '').trim());
    expect(await read()).toMatchObject({ lines: [], paymentStatus: 'idle' });

    await putCart();
    expect(await read()).toMatchObject({ lines: [{ name: 'Mug' }], totalCents: 1100, tipPrompt: { presets: [{ bps: 1500, cents: 150 }, { bps: 2000, cents: 200 }] } });

    controller.abort();
    await vi.waitFor(() => expect(hub.subscriberCount({ orgId: ORG, registerId: REGISTER.id })).toBe(0));
  });

  it('is not given another register\'s cart', async () => {
    const res = await fetch(`${base}/api/display/stream`, { headers: { 'X-Display-Token': TOKEN } });
    const first = await frames(res, 1);
    expect(first[0]).toMatchObject({ lines: [] });
    await hub.updateCart({ orgId: ORG, registerId: 'reg-other', allowOpenPrice: false }, { items: [{ productId: 'p9', quantity: 1 }], giftCards: [], appliedDiscounts: [], paymentStatus: 'idle' }, { mayGrantManualDiscount: false });
    expect(hub.subscriberCount({ orgId: ORG, registerId: REGISTER.id })).toBe(1);
    expect(hub.currentTip({ orgId: ORG, registerId: REGISTER.id })).toBeNull();
  });

  it('is closed when the display is revoked', async () => {
    asUser({ registers: { read: true, write: true } });
    const res = await fetch(`${base}/api/display/stream`, { headers: { 'X-Display-Token': TOKEN } });
    await frames(res, 1);
    a.revokeCustomerDisplay.mockResolvedValue(display({ revokedAt: Date.now() }));
    await request(app).delete(`/api/display/devices/${DISP_ID}`).set('Authorization', `Bearer ${userToken()}`);
    await vi.waitFor(() => expect(hub.subscriberCount({ orgId: ORG, registerId: REGISTER.id })).toBe(0));
  });
});
