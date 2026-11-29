import { describe, it, expect, vi, beforeEach } from 'vitest';

const adapter = {
  getSettings: vi.fn(),
  createGiftCard: vi.fn(),
  reloadGiftCard: vi.fn(),
  voidGiftCard: vi.fn(),
  redeemGiftCard: vi.fn(),
  getGiftCard: vi.fn(),
  findGiftCardByHash: vi.fn(),
  expireGiftCards: vi.fn(),
  refundToGiftCards: vi.fn(),
  createAuditLog: vi.fn(),
};

vi.mock('../database', () => ({ default: { getAdapter: () => adapter } }));

const gc = await import('../giftCards');
const lockout = await import('../giftCardLockout');
const { ConflictError, ForbiddenError, NotFoundError, ValidationError } = await import('../../utils/errors');

const req = { user: { id: 'user-1', email: 'a@b.c', roleIds: [], roles: [] } } as never;
const till = { user: { id: 'register:abc', email: 'till@x.y', roleIds: [], roles: [] } } as never;
const anonymous = {} as never;

const ON = { features: { giftCards: true }, config: {} };
const CARD = { id: 'card-1', last4: 'ABCD', status: 'active', expiresAt: null, balanceCents: 5000, createdAt: 1 };

beforeEach(() => {
  lockout.resetGiftCardLockouts();
  Object.values(adapter).forEach((fn) => fn.mockReset());
  adapter.getSettings.mockResolvedValue(ON);
  adapter.createAuditLog.mockResolvedValue({});
});

describe('gift card codes', () => {
  it('generates 16 unambiguous characters that validate', () => {
    for (let i = 0; i < 200; i++) {
      const code = gc.generateCode();
      expect(code).toHaveLength(gc.CODE_LENGTH);
      expect(code).toMatch(/^[A-HJKMNP-TV-Z2-9]{16}$/);
      expect(code).not.toMatch(/[0O1IL]/);
      expect(gc.isValidCode(code)).toBe(true);
    }
  });

  it('rejects every single-character substitution at every position', () => {
    const code = gc.generateCode();
    let tried = 0;
    for (let pos = 0; pos < code.length; pos++) {
      for (const ch of gc.CODE_ALPHABET) {
        if (ch === code[pos]) continue;
        const typo = code.slice(0, pos) + ch + code.slice(pos + 1);
        expect(gc.isValidCode(typo), `${code} -> ${typo}`).toBe(false);
        tried++;
      }
    }
    expect(tried).toBe(16 * (gc.CODE_ALPHABET.length - 1));
  });

  it('rejects wrong lengths and characters outside the alphabet', () => {
    const code = gc.generateCode();
    expect(gc.isValidCode(code.slice(1))).toBe(false);
    expect(gc.isValidCode(`${code}A`)).toBe(false);
    expect(gc.isValidCode(`0${code.slice(1)}`)).toBe(false);
    expect(gc.isValidCode('')).toBe(false);
  });

  it('normalizes case, spaces and dashes before validating and hashing', () => {
    const code = gc.generateCode();
    const messy = ` ${gc.formatCode(code).toLowerCase().replace(/-/g, ' - ')} `;
    expect(gc.formatCode(code)).toMatch(/^\w{4}-\w{4}-\w{4}-\w{4}$/);
    expect(gc.normalizeCode(messy)).toBe(code);
    expect(gc.isValidCode(messy)).toBe(true);
    expect(gc.hashCode(messy)).toBe(gc.hashCode(code));
    expect(gc.hashCode(code)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('issue', () => {
  it('refuses when the feature is off', async () => {
    adapter.getSettings.mockResolvedValue({ features: {}, config: {} });
    await expect(gc.issue(req, 1000)).rejects.toBeInstanceOf(ForbiddenError);
    adapter.getSettings.mockResolvedValue(null);
    await expect(gc.issue(req, 1000)).rejects.toBeInstanceOf(ForbiddenError);
    expect(adapter.createGiftCard).not.toHaveBeenCalled();
  });

  it('stores only the hash and last four, and returns the plaintext code once', async () => {
    adapter.createGiftCard.mockResolvedValue({ ...CARD, balanceCents: 2500 });
    const issued = await gc.issue(req, 2500);

    const stored = adapter.createGiftCard.mock.calls[0][0];
    const plain = gc.normalizeCode(issued.code);
    expect(gc.isValidCode(issued.code)).toBe(true);
    expect(stored).toEqual({
      codeHash: gc.hashCode(plain),
      last4: plain.slice(-4),
      amountCents: 2500,
      expiresAt: null,
      actorId: 'user-1',
    });
    expect(JSON.stringify([stored, adapter.createAuditLog.mock.calls])).not.toContain(plain);
    expect(issued).toMatchObject({ id: 'card-1', balanceCents: 2500, expiresAt: null });
    expect(adapter.createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'create', entity: 'gift_card', entityId: 'card-1' })
    );
  });

  it('sets expires_at from giftCardExpiryMonths when configured', async () => {
    adapter.getSettings.mockResolvedValue({ features: { giftCards: true }, config: { giftCardExpiryMonths: 12 } });
    adapter.createGiftCard.mockResolvedValue(CARD);
    const before = new Date();
    await gc.issue(req, 1000);
    const expected = new Date(before);
    expected.setUTCMonth(expected.getUTCMonth() + 12);
    const got = adapter.createGiftCard.mock.calls[0][0].expiresAt as number;
    expect(Math.abs(got - expected.getTime())).toBeLessThan(5000);
  });

  it('does not attribute a till or API key to a user row', async () => {
    adapter.createGiftCard.mockResolvedValue(CARD);
    await gc.issue(till, 1000);
    await gc.issue(anonymous, 1000);
    expect(adapter.createGiftCard.mock.calls[0][0].actorId).toBeNull();
    expect(adapter.createGiftCard.mock.calls[1][0].actorId).toBeNull();
  });

  it.each([0, -5, 1.5, gc.GIFT_CARD_MAX_CENTS + 1, Number.NaN])('rejects the amount %s', async (amount) => {
    await expect(gc.issue(req, amount)).rejects.toBeInstanceOf(ValidationError);
    expect(adapter.createGiftCard).not.toHaveBeenCalled();
  });
});

describe('config schema', () => {
  it('accepts null, absent and whole months, and rejects the rest', () => {
    expect(gc.giftCardConfigSchema.safeParse({}).success).toBe(true);
    expect(gc.giftCardConfigSchema.safeParse({ giftCardExpiryMonths: null }).success).toBe(true);
    expect(gc.giftCardConfigSchema.safeParse({ giftCardExpiryMonths: 24 }).success).toBe(true);
    expect(gc.giftCardConfigSchema.safeParse({ giftCardExpiryMonths: 0 }).success).toBe(false);
    expect(gc.giftCardConfigSchema.safeParse({ giftCardExpiryMonths: 1.5 }).success).toBe(false);
    expect(gc.giftCardConfigSchema.safeParse({ giftCardExpiryMonths: '12' }).success).toBe(false);
  });
});

describe('reload and void', () => {
  it('reloads and audits the before and after balance', async () => {
    adapter.getGiftCard.mockResolvedValue(CARD);
    adapter.reloadGiftCard.mockResolvedValue({ ...CARD, balanceCents: 7000 });
    const card = await gc.reload(req, 'card-1', 2000);
    expect(card.balanceCents).toBe(7000);
    expect(adapter.reloadGiftCard).toHaveBeenCalledWith('card-1', 2000, 'user-1', expect.any(Number));
    expect(adapter.createAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: 'update', entity: 'gift_card' }));
  });

  it('reload on an unknown card or bad amount is refused, and the adapter refusal propagates', async () => {
    adapter.getGiftCard.mockResolvedValueOnce(null);
    await expect(gc.reload(req, 'nope', 1000)).rejects.toBeInstanceOf(NotFoundError);
    await expect(gc.reload(req, 'card-1', 0)).rejects.toBeInstanceOf(ValidationError);
    adapter.getGiftCard.mockResolvedValue(CARD);
    adapter.reloadGiftCard.mockRejectedValue(new ConflictError('This gift card is void'));
    await expect(gc.reload(req, 'card-1', 1000)).rejects.toBeInstanceOf(ConflictError);
    expect(adapter.createAuditLog).not.toHaveBeenCalled();
  });

  it('voids and audits; refuses an unknown card and a redeemed one', async () => {
    adapter.getGiftCard.mockResolvedValue(CARD);
    adapter.voidGiftCard.mockResolvedValue({ ...CARD, status: 'void', balanceCents: 0 });
    expect(await gc.voidCard(req, 'card-1')).toMatchObject({ status: 'void', balanceCents: 0 });
    expect(adapter.createAuditLog).toHaveBeenCalledTimes(1);

    adapter.voidGiftCard.mockRejectedValue(new ConflictError('redeemed'));
    await expect(gc.voidCard(req, 'card-1')).rejects.toBeInstanceOf(ConflictError);
    expect(adapter.createAuditLog).toHaveBeenCalledTimes(1);

    adapter.getGiftCard.mockResolvedValue(null);
    await expect(gc.voidCard(req, 'nope')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('is unavailable when the feature is off', async () => {
    adapter.getSettings.mockResolvedValue({ features: {} });
    await expect(gc.voidCard(req, 'card-1')).rejects.toBeInstanceOf(ForbiddenError);
    await expect(gc.reload(req, 'card-1', 100)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(gc.redeem(gc.generateCode(), 100)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('redeem, lookup and balance', () => {
  it('rejects a mistyped code before touching the database', async () => {
    const code = gc.generateCode();
    const typo = (code[0] === 'A' ? 'B' : 'A') + code.slice(1);
    await expect(gc.findByCode(typo)).rejects.toBeInstanceOf(ValidationError);
    expect(adapter.findGiftCardByHash).not.toHaveBeenCalled();
  });

  it('looks the card up by hash and redeems against its id', async () => {
    const code = gc.generateCode();
    adapter.findGiftCardByHash.mockResolvedValue(CARD);
    adapter.redeemGiftCard.mockResolvedValue({ ...CARD, balanceCents: 4000 });
    const card = await gc.redeem(gc.formatCode(code), 1000, { orderId: 'o1', actorId: 'u1' });
    expect(adapter.findGiftCardByHash).toHaveBeenCalledWith(gc.hashCode(code));
    expect(adapter.redeemGiftCard).toHaveBeenCalledWith({
      cardId: 'card-1', amountCents: 1000, orderId: 'o1', actorId: 'u1', nowMs: expect.any(Number),
    });
    expect(card.balanceCents).toBe(4000);

    await gc.redeem(code, 1000);
    expect(adapter.redeemGiftCard).toHaveBeenLastCalledWith(expect.objectContaining({ orderId: null, actorId: null }));
  });

  it('reports an unknown code as not found', async () => {
    adapter.findGiftCardByHash.mockResolvedValue(null);
    await expect(gc.redeem(gc.generateCode(), 100)).rejects.toBeInstanceOf(NotFoundError);
  });

  it('balance is the card balance, and an unknown card is not found', async () => {
    adapter.getGiftCard.mockResolvedValueOnce(CARD);
    expect(await gc.balance('card-1')).toBe(5000);
    adapter.getGiftCard.mockResolvedValueOnce(null);
    await expect(gc.balance('nope')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('expireDue', () => {
  it('does nothing while the feature is off', async () => {
    adapter.getSettings.mockResolvedValue({ features: {} });
    expect(await gc.expireDue(5)).toBe(0);
    expect(adapter.expireGiftCards).not.toHaveBeenCalled();
  });

  it('sweeps with the given clock, defaulting to now', async () => {
    adapter.expireGiftCards.mockResolvedValue(2);
    expect(await gc.expireDue(123)).toBe(2);
    expect(adapter.expireGiftCards).toHaveBeenCalledWith(123);
    await gc.expireDue();
    expect(adapter.expireGiftCards).toHaveBeenLastCalledWith(expect.any(Number));
  });
});

describe('resolveForUse (lockout on lookup and checkout)', () => {
  const keys = lockout.lockoutKeys('reg-1', '10.0.0.1');
  const good = gc.generateCode();
  const typo = good.slice(0, 15) + (good[15] === 'A' ? 'B' : 'A');

  it('refuses when the feature is off', async () => {
    adapter.getSettings.mockResolvedValue({ features: {}, config: {} });
    await expect(gc.resolveForUse(good, keys)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('returns the card for a good code', async () => {
    adapter.findGiftCardByHash.mockResolvedValue(CARD);
    await expect(gc.resolveForUse(good, keys)).resolves.toBe(CARD);
  });

  it('locks after five bad codes, mixing bad check digits and unknown hashes, even for a good code', async () => {
    adapter.findGiftCardByHash.mockResolvedValue(null);
    for (let i = 0; i < 3; i++) await expect(gc.resolveForUse(good, keys)).rejects.toBeInstanceOf(NotFoundError);
    for (let i = 0; i < 2; i++) await expect(gc.resolveForUse(typo, keys)).rejects.toBeInstanceOf(ValidationError);

    adapter.findGiftCardByHash.mockClear();
    adapter.findGiftCardByHash.mockResolvedValue(CARD);
    await expect(gc.resolveForUse(good, keys)).rejects.toMatchObject({ statusCode: 429 });
    expect(adapter.findGiftCardByHash).not.toHaveBeenCalled();
  });

  it('does not count a database failure as a bad code', async () => {
    adapter.findGiftCardByHash.mockRejectedValue(new Error('db down'));
    for (let i = 0; i < 6; i++) await expect(gc.resolveForUse(good, keys)).rejects.toThrow('db down');
    adapter.findGiftCardByHash.mockResolvedValue(CARD);
    await expect(gc.resolveForUse(good, keys)).resolves.toBe(CARD);
  });
});

describe('bindGiftCardPayments', () => {
  const keys = lockout.lockoutKeys('reg-1', '10.0.0.1');
  const code = gc.generateCode();

  it('swaps the code for the card id and leaves other tenders alone', async () => {
    adapter.findGiftCardByHash.mockResolvedValue(CARD);
    const bound = await gc.bindGiftCardPayments(
      [
        { method: 'gift_card', amount: 10, reference: code },
        { method: 'cash', amount: 5 },
      ],
      keys
    );
    expect(bound).toEqual([
      { method: 'gift_card', amount: 10, reference: 'card-1' },
      { method: 'cash', amount: 5 },
    ]);
    expect(JSON.stringify(bound)).not.toContain(code);
  });

  it('refuses a gift card payment with no code', async () => {
    await expect(gc.bindGiftCardPayments([{ method: 'gift_card', amount: 10 }], keys)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('giftCardShare', () => {
  const keys = lockout.lockoutKeys('reg-1', '10.0.0.1');
  const code = gc.generateCode();

  it('is the balance, capped at what is left to pay, and writes nothing', async () => {
    adapter.findGiftCardByHash.mockResolvedValue(CARD);
    await expect(gc.giftCardShare(code, 9000, keys)).resolves.toEqual({ cardId: 'card-1', last4: 'ABCD', cents: 5000 });
    await expect(gc.giftCardShare(code, 1200, keys)).resolves.toMatchObject({ cents: 1200 });
    expect(adapter.redeemGiftCard).not.toHaveBeenCalled();
  });

  it.each([
    { status: 'void' },
    { status: 'expired' },
    { expiresAt: 1 },
  ])('refuses a card that cannot be spent (%o)', async (override) => {
    adapter.findGiftCardByHash.mockResolvedValue({ ...CARD, ...override });
    await expect(gc.giftCardShare(code, 100, keys)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('prepareSales', () => {
  it('needs nothing from settings when nothing is sold', async () => {
    adapter.getSettings.mockResolvedValue({ features: {}, config: {} });
    await expect(gc.prepareSales(req, [])).resolves.toEqual({ codes: [], sales: [] });
  });

  it('returns codes apart from the hashed inputs, which never hold a code', async () => {
    adapter.getSettings.mockResolvedValue({ features: { giftCards: true }, config: { giftCardExpiryMonths: 12 } });
    const { codes, sales } = await gc.prepareSales(req, [2500, 100]);
    expect(codes).toHaveLength(2);
    codes.forEach((formatted, i) => {
      const code = gc.normalizeCode(formatted);
      expect(gc.isValidCode(code)).toBe(true);
      expect(sales[i]).toMatchObject({ codeHash: gc.hashCode(code), last4: code.slice(-4), actorId: 'user-1' });
      expect(sales[i].expiresAt).toBeGreaterThan(Date.now());
      expect(JSON.stringify(sales[i])).not.toContain(code);
    });
    expect(sales.map((sale) => sale.amountCents)).toEqual([2500, 100]);
  });

  it('refuses when the feature is off, and a bad amount', async () => {
    adapter.getSettings.mockResolvedValue({ features: {}, config: {} });
    await expect(gc.prepareSales(req, [100])).rejects.toBeInstanceOf(ForbiddenError);
    adapter.getSettings.mockResolvedValue(ON);
    await expect(gc.prepareSales(req, [0])).rejects.toBeInstanceOf(ValidationError);
    await expect(gc.prepareSales(req, [gc.GIFT_CARD_MAX_CENTS + 1])).rejects.toBeInstanceOf(ValidationError);
  });

  it('leaves the actor empty for a till session', async () => {
    const { sales } = await gc.prepareSales(till, [100]);
    expect(sales[0].actorId).toBeNull();
  });
});

describe('refundToCards', () => {
  it('re-credits through the adapter in cents and audits each card', async () => {
    adapter.refundToGiftCards.mockResolvedValue([{ cardId: 'card-1', last4: 'ABCD', amountCents: 1250 }]);
    const parts = await gc.refundToCards(req, 'order-1', 12.5);
    expect(adapter.refundToGiftCards).toHaveBeenCalledWith('order-1', 1250, 'user-1', expect.any(Number));
    expect(parts).toEqual([{ cardId: 'card-1', last4: 'ABCD', amountCents: 1250, amount: 12.5 }]);
    expect(adapter.createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ entity: 'gift_card', entityId: 'card-1', after: { last4: 'ABCD', refundedCents: 1250, orderId: 'order-1' } })
    );
  });

  it('refuses when the feature is off', async () => {
    adapter.getSettings.mockResolvedValue({ features: {}, config: {} });
    await expect(gc.refundToCards(req, 'order-1', 1)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
