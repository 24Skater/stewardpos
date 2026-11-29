import { describe, it, expect, vi, beforeEach } from 'vitest';
import { liabilityFromSums } from '../../adapters/db/giftCardLedger';

const getSettings = vi.fn();
const createMessageLog = vi.fn();
const getMessageTemplates = vi.fn();
const getGiftCardLiability = vi.fn();
const getGiftCard = vi.fn();
const listGiftCards = vi.fn();
const getGiftCardHistory = vi.fn();

vi.mock('../database', () => ({
  default: {
    getAdapter: () => ({
      getSettings,
      createMessageLog,
      getMessageTemplates,
      getGiftCardLiability,
      getGiftCard,
      listGiftCards,
      getGiftCardHistory,
    }),
  },
}));

const { emailGiftCards, liabilityToDollars, history, listCards, giftCardPresetsSchema } = await import('../giftCards');
const { getGiftCardLiability: reportLiability } = await import('../reports');
const { default: logger } = await import('../../utils/logger');

const CODE = 'ABCD-EFGH-JKMN-PQRS';

beforeEach(() => {
  vi.clearAllMocks();
  getSettings.mockResolvedValue(null);
  createMessageLog.mockResolvedValue(undefined);
  getMessageTemplates.mockResolvedValue([]);
});

describe('liability math', () => {
  it('folds ledger sums into report totals with redeem, void and expire as positive amounts', () => {
    expect(
      liabilityFromSums(7_000, { issue: 10_000, reload: 500, redeem: -2_500, void: -1_000, expire: -300, adjust: 200 })
    ).toEqual({
      outstandingCents: 7_000,
      issuedCents: 10_000,
      reloadedCents: 500,
      redeemedCents: 2_500,
      voidedCents: 1_000,
      expiredCents: 300,
      adjustedCents: 200,
    });
  });

  it('is all zero for an empty ledger', () => {
    expect(Object.values(liabilityFromSums(0, {})).every((v) => v === 0)).toBe(true);
  });

  it('reports dollars on the wire', async () => {
    getGiftCardLiability.mockResolvedValue(
      liabilityFromSums(1_999, { issue: 2_500, redeem: -501 })
    );
    expect(await reportLiability({ from: 1, to: 2 })).toEqual({
      outstanding: 19.99,
      issued: 25,
      reloaded: 0,
      redeemed: 5.01,
      voided: 0,
      expired: 0,
      adjusted: 0,
    });
    expect(getGiftCardLiability).toHaveBeenCalledWith({ from: 1, to: 2 });
    expect(liabilityToDollars(liabilityFromSums(5, {})).outstanding).toBe(0.05);
  });
});

describe('card list and history', () => {
  it('lists a page', async () => {
    listGiftCards.mockResolvedValue({ cards: [], total: 0 });
    await listCards(10, 20);
    expect(listGiftCards).toHaveBeenCalledWith(10, 20);
  });

  it('returns history for a known card and refuses an unknown one', async () => {
    getGiftCard.mockResolvedValueOnce({ id: 'c1' });
    getGiftCardHistory.mockResolvedValue([{ id: 'l1' }]);
    expect(await history('c1')).toEqual([{ id: 'l1' }]);
    getGiftCard.mockResolvedValueOnce(null);
    await expect(history('nope')).rejects.toThrow(/not found/i);
  });
});

describe('presets setting', () => {
  it('accepts whole-cent presets and rejects bad ones', () => {
    expect(giftCardPresetsSchema.safeParse({ giftCardPresetsCents: [2500, 5000] }).success).toBe(true);
    expect(giftCardPresetsSchema.safeParse({}).success).toBe(true);
    expect(giftCardPresetsSchema.safeParse({ giftCardPresetsCents: [0] }).success).toBe(false);
    expect(giftCardPresetsSchema.safeParse({ giftCardPresetsCents: [1.5] }).success).toBe(false);
    expect(giftCardPresetsSchema.safeParse({ giftCardPresetsCents: Array(9).fill(100) }).success).toBe(false);
  });
});

describe('emailing a sold card', () => {
  it('renders the code and amount, logs no body, and keeps the code out of the server log', async () => {
    const info = vi.spyOn(logger, 'info').mockImplementation(() => logger);
    await emailGiftCards('buyer@example.com', [{ code: CODE, amountCents: 2500 }]);

    expect(createMessageLog).toHaveBeenCalledTimes(1);
    const logged = createMessageLog.mock.calls[0][0];
    expect(logged).toMatchObject({ channel: 'email', template: 'gift_card', recipient: 'buyer@example.com', status: 'logged' });
    expect(JSON.stringify(logged)).not.toContain(CODE);
    const lines = info.mock.calls.map((c) => String(c[0])).join('\n');
    expect(lines).toContain('buyer@example.com');
    expect(lines).not.toContain(CODE);
    expect(lines).not.toContain('$25.00');
    info.mockRestore();
  });

  it('sends nothing when the template is switched off', async () => {
    getMessageTemplates.mockResolvedValue([{ key: 'gift_card', channel: 'email', subject: 's', body: 'b', enabled: false }]);
    await emailGiftCards('buyer@example.com', [{ code: CODE, amountCents: 2500 }]);
    expect(createMessageLog).not.toHaveBeenCalled();
  });

  it('swallows a lookup failure so a paid sale never fails', async () => {
    getMessageTemplates.mockRejectedValue(new Error('db down'));
    await expect(emailGiftCards('buyer@example.com', [{ code: CODE, amountCents: 1 }])).resolves.toBeUndefined();
  });
});
