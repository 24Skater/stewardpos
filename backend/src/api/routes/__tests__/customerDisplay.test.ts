import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import http from 'http';
import type { AddressInfo } from 'net';
import type { TipRequest } from '../../../services/tips';

/**
 * Customer display: pairing, token scope, the register-fed stream, the tip choice and revocation,
 * end to end through the real routes. Only the database adapter and the catalog pricing are faked;
 * the tip rules (`resolveTipCents`), the hub and the token checks are real.
 */

const ORG = '00000000-0000-0000-0000-000000000001';
const OTHER_ORG = '11111111-1111-1111-1111-111111111111';

interface FakeDisplay {
  id: string;
  orgId: string;
  registerId: string;
  isTouch: boolean;
  pairingCodePrefix: string;
  pairingCodeHash: string;
  pairingExpiresAt: number;
  tokenPrefix: string | null;
  tokenHash: string | null;
  enrolledAt: number | null;
  createdBy: string | null;
  createdAt: number;
  revokedAt: number | null;
}

const registerRow = { id: 'rA', orgId: ORG, displayCode: 'MAIN-01', status: 'active', hasCashDrawer: true, acceptsCash: true, canRefund: true, allowOpenPrice: false, requireSignIn: false, canOpenDrawerNoSale: false, terminalProvider: null, terminalDeviceId: null };

interface FakeState {
  registerId: string;
  version: number;
  snapshot: object;
  baseCents: number;
  choice: object | null;
  updatedAt: number;
}

let displays: Map<string, FakeDisplay>;
let states: Map<string, FakeState>;
let seq: number;
let settings: Record<string, unknown>;

function resetState(): void {
  displays = new Map();
  states = new Map();
  seq = 0;
  settings = {
    features: { customerDisplay: true, tips: true },
    config: { tipPresetsBps: [1500, 2000], tipAllowCustom: true },
    storeName: 'Corner Shop',
    logoUrl: '/uploads/logos/a.png',
  };
}
resetState();

const copy = <T extends object>(row: T | undefined): T | null => (row ? { ...row } : null);

const adapter = {
  getUserByEmail: vi.fn(),
  createAuditLog: vi.fn(),
  getSettings: async () => settings,
  getRegisters: async () => [],
  // No register token exists here, so a display token offered as one finds nothing.
  getRegisterCredentialsByTokenPrefix: async () => [],
  getRegisterById: async (id: string) => (id === 'rA' ? { ...registerRow } : null),
  createCustomerDisplay: async (p: { registerId: string; isTouch: boolean; pairingCodePrefix: string; pairingCodeHash: string; pairingExpiresAt: number; createdBy: string | null }) => {
    const id = `d${++seq}`;
    const row: FakeDisplay = { id, orgId: ORG, registerId: p.registerId, isTouch: p.isTouch, pairingCodePrefix: p.pairingCodePrefix, pairingCodeHash: p.pairingCodeHash, pairingExpiresAt: p.pairingExpiresAt, tokenPrefix: null, tokenHash: null, enrolledAt: null, createdBy: p.createdBy, createdAt: Date.now(), revokedAt: null };
    displays.set(id, row);
    return { ...row };
  },
  getCustomerDisplayById: async (id: string) => copy(displays.get(id)),
  listCustomerDisplays: async (registerId: string) => [...displays.values()].filter((d) => d.registerId === registerId && d.revokedAt == null).map((d) => ({ ...d })),
  getCustomerDisplaysByPairingPrefix: async (prefix: string) => [...displays.values()].filter((d) => d.pairingCodePrefix === prefix).map((d) => ({ ...d })),
  getCustomerDisplaysByTokenPrefix: async (prefix: string) => [...displays.values()].filter((d) => d.tokenPrefix === prefix).map((d) => ({ ...d })),
  redeemCustomerDisplay: async (id: string, p: { tokenPrefix: string; tokenHash: string; enrolledAt: number }) => {
    const row = displays.get(id);
    if (!row || row.enrolledAt != null || row.revokedAt != null) return null;
    Object.assign(row, { tokenPrefix: p.tokenPrefix, tokenHash: p.tokenHash, enrolledAt: p.enrolledAt });
    return { ...row };
  },
  setCustomerDisplayTouch: async (id: string, isTouch: boolean) => {
    const row = displays.get(id);
    if (!row || row.revokedAt != null) return null;
    row.isTouch = isTouch;
    return { ...row };
  },
  // Mirrors the SQL of both adapters: version rises per write, an older report is refused, a tip pick is compare-and-set.
  getDisplayState: async (registerId: string) => {
    const row = states.get(registerId);
    return row ? structuredClone(row) : null;
  },
  saveDisplayState: async (p: { registerId: string; snapshot: object; baseCents: number; hasSale: boolean; updatedAt: number }) => {
    if (p.registerId !== 'rA') return false;
    const old = states.get(p.registerId);
    if (old && old.updatedAt > p.updatedAt) return false;
    states.set(p.registerId, structuredClone({ registerId: p.registerId, version: (old?.version ?? 0) + 1, snapshot: p.snapshot, baseCents: p.baseCents, choice: p.hasSale ? (old?.choice ?? null) : null, updatedAt: p.updatedAt }));
    return true;
  },
  saveDisplayTipChoice: async (registerId: string, expectedVersion: number, p: { snapshot: object; choice: object; updatedAt: number }) => {
    const old = states.get(registerId);
    if (!old || old.version !== expectedVersion) return false;
    states.set(registerId, structuredClone({ ...old, snapshot: p.snapshot, choice: p.choice, version: old.version + 1, updatedAt: p.updatedAt }));
    return true;
  },
  revokeCustomerDisplay: async (id: string) => {
    const row = displays.get(id);
    if (!row || row.revokedAt != null) return null;
    row.revokedAt = Date.now();
    return { ...row };
  },
};

vi.mock('../../../services/database', () => ({ default: { getAdapter: () => adapter } }));

vi.mock('../../../services/cartPricing', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../services/cartPricing')>();
  const { resolveTipCents } = await import('../../../services/tips');
  return {
    ...original,
    // One $10.00 coffee, $1.00 tax; the tip goes through the real tip rules.
    priceCart: vi.fn(async (items: Array<{ quantity: number }>, _d: unknown, _a: unknown, options: { tip?: TipRequest; donation?: unknown }) => {
      if (items.length === 0 && !options.donation) throw new Error('priceCart called with no items');
      const tipCents = resolveTipCents(options.tip, 1000, settings);
      return {
        items: [{ nameSnapshot: 'Coffee', size: 'Large', color: undefined, modifiers: [{ optionId: 'o', name: 'Oat milk', priceDelta: 0 }], quantity: items[0]?.quantity ?? 1, unitPrice: 10, lineTotal: 10, costCents: 400, taxCents: 100 }],
        subtotal: 10, discountTotal: 0, taxTotal: 1, tip: tipCents / 100, total: 11 + tipCents / 100, netSalesCents: 1000,
      };
    }),
  };
});

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');
const { resetDisplayHub, THANK_YOU_MS } = await import('../../../services/displayHub');

const permsFor = (permissions: Record<string, unknown>, orgId: string) => ({
  id: 'u1', email: 'u@example.com', orgId, status: 'active', roleIds: ['r1'],
  roles: [{ id: 'r1', name: 'Actor', systemRole: 'standard', permissions }],
});
const ADMIN = permsFor({ registers: { read: true, write: true, delete: true } }, ORG);
const CASHIER = permsFor({ orders: { read: true, write: true } }, ORG);
const OTHER_ADMIN = permsFor({ registers: { read: true, write: true, delete: true } }, OTHER_ORG);
const USERS: Record<string, unknown> = { 'admin@example.com': { ...ADMIN, email: 'admin@example.com' }, 'cashier@example.com': { ...CASHIER, email: 'cashier@example.com' }, 'other@example.com': { ...OTHER_ADMIN, email: 'other@example.com' } };
const auth = (email: string) => ({ Authorization: `Bearer ${jwt.sign({ id: 'u1', email, roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}` });
const asAdmin = () => auth('admin@example.com');
const asCashier = () => ({ ...auth('cashier@example.com'), 'X-Register-Id': 'rA' });

const CART = { items: [{ productId: 'p1', quantity: 1 }] };

beforeEach(() => {
  vi.clearAllMocks();
  resetState();
  resetDisplayHub();
  adapter.getUserByEmail.mockImplementation(async (email: string) => USERS[email] ?? null);
  adapter.createAuditLog.mockResolvedValue({});
});

afterEach(() => resetDisplayHub());

async function pairDisplay(isTouch: boolean): Promise<{ token: string; id: string }> {
  const issued = await request(app).post('/api/registers/rA/displays').set(asAdmin()).send({ isTouch });
  expect(issued.status).toBe(201);
  const paired = await request(app).post('/api/display/pair').send({ code: issued.body.data.code });
  expect(paired.status).toBe(201);
  return { token: paired.body.data.token as string, id: issued.body.data.display.id as string };
}

const putCart = (body: object) => request(app).put('/api/display/cart').set(asCashier()).send(body);

describe('pairing', () => {
  it('mints an sdt_ token, stores only its hash, and audits both steps', async () => {
    const { token, id } = await pairDisplay(true);

    expect(token).toMatch(/^sdt_[0-9a-f]{8}_[0-9a-f]{64}$/);
    const row = displays.get(id)!;
    expect(row.tokenHash).toMatch(/^\$2[aby]\$/);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(adapter.createAuditLog).toHaveBeenCalledTimes(2);
  });

  it('accepts a code once, and refuses an unknown one', async () => {
    const issued = await request(app).post('/api/registers/rA/displays').set(asAdmin()).send({});
    const code = issued.body.data.code as string;

    expect((await request(app).post('/api/display/pair').send({ code })).status).toBe(201);
    expect((await request(app).post('/api/display/pair').send({ code })).status).toBe(401);
    expect((await request(app).post('/api/display/pair').send({ code: 'ZZZZ-ZZZZ' })).status).toBe(401);
    expect((await request(app).post('/api/display/pair').send({})).status).toBe(400);
  });

  it('refuses an expired code', async () => {
    const issued = await request(app).post('/api/registers/rA/displays').set(asAdmin()).send({});
    displays.get(issued.body.data.display.id as string)!.pairingExpiresAt = Date.now() - 1;

    const response = await request(app).post('/api/display/pair').send({ code: issued.body.data.code });

    expect(response.status).toBe(401);
  });

  it('does not let another org issue a code for this register', async () => {
    const response = await request(app).post('/api/registers/rA/displays').set(auth('other@example.com')).send({});

    expect(response.status).toBe(404);
  });

  it('never returns a hash or the code when listing', async () => {
    await pairDisplay(false);

    const listed = await request(app).get('/api/registers/rA/displays').set(asAdmin());

    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0]).toMatchObject({ status: 'paired', isTouch: false });
    expect(JSON.stringify(listed.body)).not.toMatch(/Hash|pairingCode|token/i);
  });

  it('switches a display between read-only and touch', async () => {
    const { id } = await pairDisplay(false);

    const response = await request(app).patch(`/api/registers/rA/displays/${id}`).set(asAdmin()).send({ isTouch: true });

    expect(response.status).toBe(200);
    expect(displays.get(id)!.isTouch).toBe(true);
  });
});

describe('token scope', () => {
  it('is rejected on every route that is not the display API', async () => {
    const { token } = await pairDisplay(true);
    const asDisplay = { 'X-Display-Token': token };

    const attempts = [
      request(app).get('/api/orders').set(asDisplay),
      request(app).get('/api/products').set(asDisplay),
      request(app).get('/api/registers/rA/displays').set(asDisplay),
      request(app).post('/api/registers/rA/heartbeat').set({ 'X-Register-Token': token }),
      request(app).get('/api/orders').set({ Authorization: `Bearer ${token}` }),
      request(app).put('/api/display/cart').set(asDisplay).send(CART),
      request(app).get('/api/display/choice').set(asDisplay),
    ];
    for (const attempt of attempts) expect((await attempt).status).toBe(401);
  });

  it('is required: a register token or nothing does not open the stream or the tip route', async () => {
    expect((await request(app).get('/api/display/stream')).status).toBe(401);
    expect((await request(app).get('/api/display/stream').set({ 'X-Display-Token': 'srt_deadbeef_x' })).status).toBe(401);
    expect((await request(app).post('/api/display/tip').send({ presetBps: 1500 })).status).toBe(401);
  });
});

describe('tip choice', () => {
  it('prices a preset on the server and hands the choice to the register', async () => {
    const { token } = await pairDisplay(true);
    expect((await putCart(CART)).status).toBe(200);

    const response = await request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send({ presetBps: 1500 });

    expect(response.status).toBe(200);
    expect(response.body.data.tipCents).toBe(150);
    const choice = await request(app).get('/api/display/choice').set(asCashier());
    expect(choice.body.data.tip).toEqual({ presetBps: 1500 });
  });

  it('refuses a preset the shop does not offer, and a custom tip above the sale', async () => {
    const { token } = await pairDisplay(true);
    await putCart(CART);
    const send = (body: object) => request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send(body);

    expect((await send({ presetBps: 2500 })).status).toBe(400);
    expect((await send({ amountCents: 1001 })).status).toBe(400);
    expect((await send({ amountCents: 500, extra: 1 })).status).toBe(400);
    expect((await send({ amountCents: 500 })).status).toBe(200);
  });

  it('applies the admin cap to a custom amount, as checkout does', async () => {
    settings = { ...settings, config: { tipPresetsBps: [1500], tipCustomCap: { type: 'fixed', cents: 250 } } };
    const { token } = await pairDisplay(true);
    await putCart(CART);
    const send = (body: object) => request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send(body);

    expect((await send({ amountCents: 251 })).status).toBe(400);
    expect((await send({ amountCents: 250 })).status).toBe(200);
  });

  it('shows the cap on the prompt', async () => {
    settings = { ...settings, config: { tipPresetsBps: [1500], tipCustomCap: { type: 'percent', bps: 5000 } } };
    await pairDisplay(true);

    const mirrored = await putCart(CART);
    const { token } = await pairDisplay(true);
    const stream = await openStream(token);
    try {
      expect(mirrored.status).toBe(200);
      expect(await stream.next()).toMatchObject({ tipPrompt: { maxCustomCents: 500 } });
    } finally {
      stream.close();
    }
  });

  it('refuses a pick made against a sale that changed in the meantime', async () => {
    const { token } = await pairDisplay(true);
    await putCart(CART);
    const spy = vi.spyOn(adapter, 'saveDisplayTipChoice').mockResolvedValueOnce(false);

    const response = await request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send({ presetBps: 1500 });

    expect(response.status).toBe(409);
    spy.mockRestore();
  });

  it('refuses a custom amount when the shop turned custom tips off', async () => {
    settings = { ...settings, config: { tipPresetsBps: [1500], tipAllowCustom: false } };
    const { token } = await pairDisplay(true);
    await putCart(CART);

    const response = await request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send({ amountCents: 300 });

    expect(response.status).toBe(400);
  });

  it('is refused when tips are off', async () => {
    const { token } = await pairDisplay(true);
    await putCart(CART);
    settings = { ...settings, features: { customerDisplay: true, tips: false } };

    const response = await request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send({ presetBps: 1500 });

    expect(response.status).toBe(403);
  });

  it('is refused when the display was not paired as a touch screen', async () => {
    const { token } = await pairDisplay(false);
    await putCart(CART);

    const response = await request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send({ presetBps: 1500 });

    expect(response.status).toBe(403);
    expect((await request(app).get('/api/display/choice').set(asCashier())).body.data).toBeNull();
  });

  it('is refused when there is no sale in progress', async () => {
    const { token } = await pairDisplay(true);

    const response = await request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send({ presetBps: 1500 });

    expect(response.status).toBe(409);
  });
});

/** Opens the stream over a real socket and returns a reader for the snapshots it emits. */
async function openStream(token: string) {
  const server = http.createServer(app).listen(0);
  const { port } = server.address() as AddressInfo;
  const controller = new AbortController();
  const response = await fetch(`http://127.0.0.1:${port}/api/display/stream`, { headers: { 'X-Display-Token': token }, signal: controller.signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    status: response.status,
    async next(): Promise<Record<string, unknown> | null> {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = frame.split('\n').find((line) => line.startsWith('data: '));
          if (data) return JSON.parse(data.slice(6)) as Record<string, unknown>;
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) return null;
        buffer += decoder.decode(chunk.value);
      }
    },
    close() {
      controller.abort();
      server.closeAllConnections();
      server.close();
    },
  };
}

describe('stream', () => {
  it('starts idle with branding, follows the register cart, and goes idle after the sale', async () => {
    const { token } = await pairDisplay(true);
    const stream = await openStream(token);
    try {
      expect(await stream.next()).toMatchObject({ paymentStatus: 'idle', lines: [], tipPrompt: null, branding: { storeName: 'Corner Shop', logoUrl: '/uploads/logos/a.png' } });

      await putCart(CART);
      const live = await stream.next();
      expect(live).toMatchObject({ paymentStatus: 'cart', subtotalCents: 1000, taxCents: 100, totalCents: 1100 });
      expect(live!.lines).toEqual([{ name: 'Coffee', options: ['Large', 'Oat milk'], quantity: 1, unitPriceCents: 1000, totalCents: 1000 }]);
      expect(live!.tipPrompt).toMatchObject({ allowCustom: true, maxCustomCents: 1000, options: [{ presetBps: 1500, tipCents: 150 }, { presetBps: 2000, tipCents: 200 }] });

      await request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send({ presetBps: 2000 });
      expect(await stream.next()).toMatchObject({ tipCents: 200, totalCents: 1300, tipPrompt: null });

      await putCart({ items: [], paymentStatus: 'paid' });
      expect(await stream.next()).toMatchObject({ thankYou: true, paymentStatus: 'paid', lines: [] });
      expect(THANK_YOU_MS).toBeGreaterThan(0);

      await putCart({ items: [] });
      expect(await stream.next()).toMatchObject({ paymentStatus: 'idle', thankYou: false });
    } finally {
      stream.close();
    }
  });

  it('never shows a tip prompt, cost or tax detail to a display that is not a touch screen', async () => {
    const { token } = await pairDisplay(false);
    const stream = await openStream(token);
    try {
      await stream.next();
      await putCart(CART);
      const live = await stream.next();

      expect(live!.tipPrompt).toBeNull();
      expect(JSON.stringify(live)).not.toMatch(/cost|margin|email|user/i);
    } finally {
      stream.close();
    }
  });

  it('reads the sale from the database: a restart or another instance loses nothing', async () => {
    const { token } = await pairDisplay(true);
    await putCart(CART);
    await request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send({ presetBps: 2000 });

    resetDisplayHub(); // the in-process state a restart would lose
    const stream = await openStream(token);
    try {
      expect(await stream.next()).toMatchObject({ paymentStatus: 'cart', lines: [expect.objectContaining({ name: 'Coffee' })], tipCents: 200, totalCents: 1300 });
      expect((await request(app).get('/api/display/choice').set(asCashier())).body.data.tip).toEqual({ presetBps: 2000 });
    } finally {
      stream.close();
    }
  });

  it('keeps cost, margin, ids and people out of what is stored', async () => {
    await putCart(CART);

    const stored = JSON.stringify(states.get('rA'));

    expect(stored).toContain('Coffee');
    expect(stored).not.toMatch(/cost|margin|email|user|productId|p1/i);
  });

  it('does not let a slower, older cart report replace a newer one', async () => {
    await putCart(CART);
    const newer = states.get('rA')!;

    const applied = await adapter.saveDisplayState({ registerId: 'rA', snapshot: {}, baseCents: 0, hasSale: false, updatedAt: newer.updatedAt - 1 });

    expect(applied).toBe(false);
    expect(states.get('rA')).toEqual(newer);
  });

  it('picks up a change written by another instance on its next check', async () => {
    const { token } = await pairDisplay(true);
    const stream = await openStream(token);
    try {
      expect(await stream.next()).toMatchObject({ paymentStatus: 'idle' });
      // Another instance saves straight to the database; nothing is pushed to this one.
      await adapter.saveDisplayState({ registerId: 'rA', snapshot: { lines: [], subtotalCents: 0, discountCents: 0, taxCents: 0, tipCents: 0, totalCents: 0, tipPrompt: null, paymentStatus: 'paying' }, baseCents: 0, hasSale: false, updatedAt: Date.now() });

      expect(await stream.next()).toMatchObject({ paymentStatus: 'paying' });
    } finally {
      stream.close();
    }
  }, 10_000);

  it('keeps streaming when a check of the stored sale fails once', async () => {
    const { token } = await pairDisplay(true);
    const stream = await openStream(token);
    try {
      await stream.next();
      const failing = vi.spyOn(adapter, 'getDisplayState').mockRejectedValueOnce(new Error('db down'));
      await vi.waitFor(() => expect(failing).toHaveBeenCalled(), { timeout: 5000 });
      failing.mockRestore();

      await putCart(CART);
      expect(await stream.next()).toMatchObject({ paymentStatus: 'cart' });
    } finally {
      stream.close();
    }
  }, 10_000);

  it('lists a gift card sold as a line on the display', async () => {
    const { token } = await pairDisplay(false);
    const stream = await openStream(token);
    try {
      await stream.next();
      await putCart({ items: [{ productId: 'p1', quantity: 1 }], giftCards: [{ amountCents: 2500 }] });
      const live = await stream.next();

      expect((live!.lines as Array<{ name: string }>).map((l) => l.name)).toEqual(['Coffee', 'Gift card']);
    } finally {
      stream.close();
    }
  });

  it('shows a donation-only cart instead of going idle (T-72)', async () => {
    const put = await putCart({ items: [], donation: { amountCents: 500 } });

    expect(put.status).toBe(200);
    expect(put.body.data.lines).toHaveLength(1);
    expect(put.body.data.paymentStatus).toBe('cart');
  });

  it('is closed when the display is revoked, and the token stops working', async () => {
    const { token, id } = await pairDisplay(true);
    const stream = await openStream(token);
    try {
      await stream.next();

      const revoked = await request(app).post(`/api/registers/rA/displays/${id}/revoke`).set(asAdmin());

      expect(revoked.status).toBe(200);
      expect(await stream.next()).toBeNull();
      expect((await request(app).post('/api/display/tip').set({ 'X-Display-Token': token }).send({ presetBps: 1500 })).status).toBe(401);
      expect((await request(app).get('/api/registers/rA/displays').set(asAdmin())).body.data).toHaveLength(0);
    } finally {
      stream.close();
    }
  });

  it('is refused when the customer display feature is off', async () => {
    const { token } = await pairDisplay(true);
    settings = { ...settings, features: { customerDisplay: false } };

    const response = await request(app).get('/api/display/stream').set({ 'X-Display-Token': token });

    expect(response.status).toBe(403);
  });
});

describe('register side', () => {
  it('needs a session and the orders permission', async () => {
    expect((await request(app).put('/api/display/cart').send(CART)).status).toBe(401);
    expect((await request(app).put('/api/display/cart').set(asAdmin()).send(CART)).status).toBe(403);
  });

  it('refuses a malformed cart and ignores any client price', async () => {
    expect((await putCart({ items: [{ productId: 'p1', quantity: 0 }] })).status).toBe(400);
    const priced = await putCart({ items: [{ productId: 'p1', quantity: 1, unitPrice: 0.01 }], totalCents: 1 });
    expect(priced.status).toBe(200);
    expect(priced.body.data).toMatchObject({ totalCents: 1100, tipPrompt: null, branding: { storeName: 'Corner Shop' } });
  });
});
