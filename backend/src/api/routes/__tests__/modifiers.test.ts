import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { ValidationError } from '../../../utils/errors';

/** Modifier admin routes and the quote path that prices the chosen options. */
const getUserByEmail = vi.fn();
const createAuditLog = vi.fn();
const getProductById = vi.fn();
const getSettings = vi.fn();
const listModifierGroups = vi.fn();
const createModifierGroup = vi.fn();
const updateModifierGroup = vi.fn();
const deleteModifierGroup = vi.fn();
const createModifierOption = vi.fn();
const updateModifierOption = vi.fn();
const deleteModifierOption = vi.fn();
const listProductModifierGroups = vi.fn();
const setProductModifierGroups = vi.fn();
const setProductSoldOut = vi.fn();

const mocks = [
  getUserByEmail, createAuditLog, getProductById, getSettings, listModifierGroups, createModifierGroup,
  updateModifierGroup, deleteModifierGroup, createModifierOption, updateModifierOption, deleteModifierOption,
  listProductModifierGroups, setProductModifierGroups, setProductSoldOut,
];

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getUserByEmail,
      createAuditLog,
      getProductById,
      getSettings,
      listTaxClasses: async () => [],
      listTaxRates: async () => [],
      listModifierGroups,
      createModifierGroup,
      updateModifierGroup,
      deleteModifierGroup,
      createModifierOption,
      updateModifierOption,
      deleteModifierOption,
      listProductModifierGroups,
      setProductModifierGroups,
      setProductSoldOut,
    }),
  },
}));

const { default: config } = await import('../../../config');
const { default: app } = await import('../../../app');

const GROUP = { id: 'g1', name: 'Size', defaultMinSelections: 1, defaultMaxSelections: 1, defaultIsRequired: true, options: [] };
const OPTION = { id: 'o1', groupId: 'g1', name: 'Large', priceDelta: 1.5, sortOrder: 0, isDefault: false, soldOut: false };
const BASE = '/api/admin/modifiers';

const auth = () => ({
  Authorization: `Bearer ${jwt.sign({ id: 'u1', email: 'a@example.com', roleIds: ['r1'] }, config.jwt.secret, { expiresIn: '1h' })}`,
});

function userWith(permissions: Record<string, unknown>) {
  getUserByEmail.mockResolvedValue({
    id: 'u1',
    email: 'a@example.com',
    status: 'active',
    orgId: '00000000-0000-0000-0000-000000000001',
    roleIds: ['r1'],
    roles: [{ id: 'r1', name: 'Role', systemRole: 'standard', permissions }],
  });
}

beforeEach(() => {
  mocks.forEach((m) => {
    m.mockReset();
  });
  userWith({ inventory: { read: true, write: true }, orders: { read: true, write: true } });
  createAuditLog.mockResolvedValue({});
  listModifierGroups.mockResolvedValue([GROUP]);
  createModifierGroup.mockResolvedValue(GROUP);
  updateModifierGroup.mockResolvedValue(GROUP);
  deleteModifierGroup.mockResolvedValue(true);
  createModifierOption.mockResolvedValue(OPTION);
  updateModifierOption.mockResolvedValue(OPTION);
  deleteModifierOption.mockResolvedValue(true);
  listProductModifierGroups.mockResolvedValue([]);
  setProductModifierGroups.mockResolvedValue([]);
  setProductSoldOut.mockResolvedValue(true);
});

describe('modifier groups', () => {
  it('lists, creates with defaults, updates, and deletes, auditing each write', async () => {
    expect((await request(app).get(`${BASE}/groups`).set(auth())).body.data).toEqual([GROUP]);

    const created = await request(app).post(`${BASE}/groups`).set(auth()).send({ name: ' Size ' });
    expect(created.status).toBe(201);
    expect(createModifierGroup).toHaveBeenCalledWith({
      name: 'Size', defaultMinSelections: 0, defaultMaxSelections: null, defaultIsRequired: false,
    });
    expect(createAuditLog.mock.calls[0][0]).toMatchObject({ entity: 'modifier_group', action: 'create' });

    await request(app).put(`${BASE}/groups/g1`).set(auth()).send({ defaultIsRequired: true });
    expect(updateModifierGroup).toHaveBeenCalledWith('g1', { defaultIsRequired: true });
    expect((await request(app).delete(`${BASE}/groups/g1`).set(auth())).status).toBe(200);
    expect(createAuditLog.mock.calls).toHaveLength(3);
  });

  it('rejects a bad body and a minimum above the maximum', async () => {
    expect((await request(app).post(`${BASE}/groups`).set(auth()).send({ name: ' ' })).status).toBe(400);
    expect((await request(app).post(`${BASE}/groups`).set(auth()).send({ name: 'x', defaultMaxSelections: 0 })).status).toBe(400);
    const res = await request(app).post(`${BASE}/groups`).set(auth()).send({ name: 'x', defaultMinSelections: 3, defaultMaxSelections: 2 });
    expect(res.status).toBe(400);
    expect((await request(app).put(`${BASE}/groups/g1`).set(auth()).send({ defaultMinSelections: 3, defaultMaxSelections: 2 })).status).toBe(400);
    expect(createModifierGroup).not.toHaveBeenCalled();
  });

  it('404s unknown ids', async () => {
    updateModifierGroup.mockResolvedValue(null);
    deleteModifierGroup.mockResolvedValue(false);
    expect((await request(app).put(`${BASE}/groups/x`).set(auth()).send({ name: 'N' })).status).toBe(404);
    expect((await request(app).delete(`${BASE}/groups/x`).set(auth())).status).toBe(404);
  });

  it('requires the inventory permission', async () => {
    userWith({ orders: { read: true, write: true } });
    expect((await request(app).get(`${BASE}/groups`).set(auth())).status).toBe(403);
    userWith({ inventory: { read: true } });
    expect((await request(app).post(`${BASE}/groups`).set(auth()).send({ name: 'x' })).status).toBe(403);
  });
});

describe('modifier options', () => {
  it('creates, updates and deletes', async () => {
    const created = await request(app).post(`${BASE}/groups/g1/options`).set(auth()).send({ name: 'Large', priceDelta: 1.5 });
    expect(created.status).toBe(201);
    expect(createModifierOption).toHaveBeenCalledWith('g1', {
      name: 'Large', priceDelta: 1.5, sortOrder: 0, isDefault: false, soldOut: false,
    });
    await request(app).put(`${BASE}/options/o1`).set(auth()).send({ soldOut: true });
    expect(updateModifierOption).toHaveBeenCalledWith('o1', { soldOut: true });
    expect((await request(app).delete(`${BASE}/options/o1`).set(auth())).status).toBe(200);
    expect(createAuditLog.mock.calls[0][0]).toMatchObject({ entity: 'modifier_option' });
  });

  it('rejects a price with fractions of a cent', async () => {
    const res = await request(app).post(`${BASE}/groups/g1/options`).set(auth()).send({ name: 'x', priceDelta: 0.125 });
    expect(res.status).toBe(400);
  });

  it('404s an unknown group or option', async () => {
    createModifierOption.mockResolvedValue(null);
    updateModifierOption.mockResolvedValue(null);
    deleteModifierOption.mockResolvedValue(false);
    expect((await request(app).post(`${BASE}/groups/x/options`).set(auth()).send({ name: 'x' })).status).toBe(404);
    expect((await request(app).put(`${BASE}/options/x`).set(auth()).send({ name: 'x' })).status).toBe(404);
    expect((await request(app).delete(`${BASE}/options/x`).set(auth())).status).toBe(404);
  });
});

describe('product bindings and sold out', () => {
  it('lists, replaces bindings with defaults applied, and audits', async () => {
    expect((await request(app).get(`${BASE}/products/p1/groups`).set(auth())).status).toBe(200);
    const res = await request(app).put(`${BASE}/products/p1/groups`).set(auth()).send({ groups: [{ groupId: 'g1' }] });
    expect(res.status).toBe(200);
    expect(setProductModifierGroups).toHaveBeenCalledWith('p1', [
      { groupId: 'g1', sortOrder: 0, overrideMin: null, overrideMax: null, overrideIsRequired: null },
    ]);
    expect(createAuditLog.mock.calls[0][0]).toMatchObject({ entity: 'product', action: 'update' });
  });

  it('rejects an override minimum above its maximum and surfaces an unknown group as 400', async () => {
    const bad = await request(app)
      .put(`${BASE}/products/p1/groups`)
      .set(auth())
      .send({ groups: [{ groupId: 'g1', overrideMin: 3, overrideMax: 2 }] });
    expect(bad.status).toBe(400);
    setProductModifierGroups.mockRejectedValue(new ValidationError('Unknown modifier group'));
    expect((await request(app).put(`${BASE}/products/p1/groups`).set(auth()).send({ groups: [{ groupId: 'zz' }] })).status).toBe(400);
  });

  it('marks a product sold out, and 404s an unknown product', async () => {
    expect((await request(app).put(`${BASE}/products/p1/sold-out`).set(auth()).send({ soldOut: true })).body.data).toEqual({ soldOut: true });
    expect(setProductSoldOut).toHaveBeenCalledWith('p1', true);
    setProductSoldOut.mockResolvedValue(false);
    expect((await request(app).put(`${BASE}/products/x/sold-out`).set(auth()).send({ soldOut: true })).status).toBe(404);
    expect((await request(app).put(`${BASE}/products/p1/sold-out`).set(auth()).send({})).status).toBe(400);
  });
});

describe('POST /api/orders/quote with modifiers', () => {
  const opt = (id: string, priceDelta: number, soldOut = false) => ({ id, groupId: 'g', name: id, priceDelta, sortOrder: 0, isDefault: false, soldOut });
  const COFFEE = {
    id: 'p-coffee',
    name: 'Coffee',
    basePrice: 4,
    variants: [],
    modifierGroups: [
      { groupId: 'size', name: 'Size', sortOrder: 0, minSelections: 1, maxSelections: 1, isRequired: true, options: [opt('small', 0), opt('large', 1.5), opt('out', 1, true)] },
    ],
  };
  const quote = (item: Record<string, unknown>) =>
    request(app).post('/api/orders/quote').set(auth()).send({ items: [{ productId: 'p-coffee', quantity: 1, ...item }] });

  beforeEach(() => {
    getProductById.mockResolvedValue(COFFEE);
    getSettings.mockResolvedValue({ taxRateDefault: 0.1 });
  });

  it('prices the delta and taxes it', async () => {
    const res = await quote({ modifierOptionIds: ['large'] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ subtotal: 5.5, taxTotal: 0.55, total: 6.05 });
  });

  it('answers 400 for a missing required group, a sold-out option, and a foreign option', async () => {
    expect((await quote({})).status).toBe(400);
    expect((await quote({ modifierOptionIds: ['out'] })).status).toBe(400);
    expect((await quote({ modifierOptionIds: ['small', 'large'] })).status).toBe(400);
    expect((await quote({ modifierOptionIds: ['elsewhere'] })).status).toBe(400);
  });

  it('answers 400 for a sold-out product and for notes over 200 characters', async () => {
    getProductById.mockResolvedValue({ ...COFFEE, soldOut: true });
    expect((await quote({ modifierOptionIds: ['small'] })).status).toBe(400);
    getProductById.mockResolvedValue(COFFEE);
    expect((await quote({ modifierOptionIds: ['small'], notes: 'x'.repeat(201) })).status).toBe(400);
    expect((await quote({ modifierOptionIds: ['small'], notes: 'x'.repeat(200) })).status).toBe(200);
  });
});
