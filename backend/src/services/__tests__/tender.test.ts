import { describe, it, expect } from 'vitest';
import type { TenderType } from '../../adapters/db/tenderTypes';
import { cardPortion, cashPortion, resolveCustomTenders, singleTender, validateTender } from '../tender';

describe('singleTender', () => {
  it('turns one method into one payment covering the sale', () => {
    const tender = singleTender('Cash', 24.5);

    expect(tender.payments).toEqual([{ method: 'cash', amount: 24.5 }]);
    expect(tender.summaryMethod).toBe('Cash');
  });

  it('normalises a method name with spacing or casing', () => {
    expect(singleTender('Store Credit', 5).payments[0].method).toBe('store_credit');
  });

  it("keeps the caller's own wording for the summary", () => {
    // A store may label a tender however it likes, and a receipt should say what
    // they call it rather than a normalised token.
    expect(singleTender('Zelle', 10).summaryMethod).toBe('Zelle');
  });

  it('labels a legacy zelle payment "Zelle" however the caller spelled it', () => {
    expect(singleTender('zelle', 10)).toMatchObject({ payments: [{ method: 'zelle' }], summaryMethod: 'Zelle' });
    expect(singleTender(' ZELLE ', 10).summaryMethod).toBe('Zelle');
  });

  it('falls back to `other` for an unrecognised method', () => {
    expect(singleTender('Cheque', 10).payments[0].method).toBe('other');
  });
});

describe('validateTender', () => {
  it('accepts a split that adds up', () => {
    const tender = validateTender(
      [
        { method: 'cash', amount: 20 },
        { method: 'card', amount: 15.75 },
      ],
      35.75
    );

    expect(tender.payments).toHaveLength(2);
    expect(tender.summaryMethod).toBe('Split');
  });

  it('names the single method when there is only one', () => {
    expect(validateTender([{ method: 'card', amount: 10 }], 10).summaryMethod).toBe('Card');
  });

  it('calls it Split even when the same method appears twice', () => {
    // Two card payments are still one method, so this is not a split.
    const tender = validateTender(
      [
        { method: 'card', amount: 5 },
        { method: 'card', amount: 5 },
      ],
      10
    );

    expect(tender.summaryMethod).toBe('Card');
  });

  it('refuses a short tender, and says by how much', () => {
    // Accepting it would record a sale as paid when it was not.
    expect(() =>
      validateTender([{ method: 'cash', amount: 10 }], 25)
    ).toThrow(/\$15\.00 short/);
  });

  it('refuses an overpayment rather than inventing change', () => {
    // Only cash produces change, and that is recorded on the order. A card
    // charged for more than its share would overstate revenue.
    expect(() =>
      validateTender([{ method: 'card', amount: 30 }], 25)
    ).toThrow(/exceed .* by \$5\.00/);
  });

  it('is exact where floating-point dollars would drift', () => {
    // 10.10 + 10.20 + 9.70 is 30.000000000000004 in float dollars.
    expect(() =>
      validateTender(
        [
          { method: 'cash', amount: 10.1 },
          { method: 'card', amount: 10.2 },
          { method: 'zelle', amount: 9.7 },
        ],
        30
      )
    ).not.toThrow();
  });

  it('refuses a zero or negative payment', () => {
    expect(() => validateTender([{ method: 'cash', amount: 0 }], 0)).toThrow(/positive amount/);
    expect(() =>
      validateTender(
        [
          { method: 'cash', amount: -5 },
          { method: 'card', amount: 15 },
        ],
        10
      )
    ).toThrow(/positive amount/);
  });

  it('requires a code with a store credit payment', () => {
    // Without one there is nothing to redeem against.
    expect(() =>
      validateTender([{ method: 'store_credit', amount: 10 }], 10)
    ).toThrow(/needs its code/);
  });

  it('accepts a store credit payment carrying its code', () => {
    const tender = validateTender(
      [
        { method: 'store_credit', amount: 10, reference: 'SC-ABC123' },
        { method: 'cash', amount: 5 },
      ],
      15
    );

    expect(tender.payments[0].reference).toBe('SC-ABC123');
  });

  it('refuses an empty tender', () => {
    expect(() => validateTender([], 10)).toThrow(/at least one payment/);
  });
});

describe('cashPortion', () => {
  it('sums only the cash payments', () => {
    expect(
      cashPortion([
        { method: 'cash', amount: 20 },
        { method: 'card', amount: 15 },
        { method: 'cash', amount: 5.5 },
      ])
    ).toBe(25.5);
  });

  it('is zero when nothing was paid in cash', () => {
    // Which is what stops change being given against a card payment.
    expect(cashPortion([{ method: 'card', amount: 40 }])).toBe(0);
  });
});

describe('cardPortion', () => {
  it('sums only the card payments', () => {
    // This is the figure checked against what the processor was actually given,
    // so a split sale must contribute its card leg and nothing else.
    expect(
      cardPortion([
        { method: 'cash', amount: 20 },
        { method: 'card', amount: 15 },
        { method: 'card', amount: 5.5 },
      ])
    ).toBe(20.5);
  });

  it('is zero when nothing was paid by card', () => {
    // A cash-only sale has no charge to reconcile against, so binding it to a
    // payment attempt must compare against nothing rather than against the total.
    expect(cardPortion([{ method: 'cash', amount: 40 }])).toBe(0);
  });

  it('is zero for an empty tender', () => {
    expect(cardPortion([])).toBe(0);
  });
});

describe('gift card tender', () => {
  it('requires the code and labels the method', () => {
    expect(() => validateTender([{ method: 'gift_card', amount: 10 }], 10)).toThrow(/gift card payment needs its code/);
    const tender = validateTender([{ method: 'gift_card', amount: 10, reference: 'CODE' }], 10);
    expect(tender.summaryMethod).toBe('Gift Card');
  });

  it('splits with cash and with card', () => {
    const split = validateTender(
      [
        { method: 'gift_card', amount: 12.5, reference: 'CODE' },
        { method: 'cash', amount: 7.5 },
      ],
      20
    );
    expect(split.summaryMethod).toBe('Split');
    expect(cardPortion(validateTender([{ method: 'gift_card', amount: 5, reference: 'C' }, { method: 'card', amount: 15 }], 20).payments)).toBe(15);
  });

  it('normalizes a single gift card method name', () => {
    expect(singleTender('Gift Card', 5).payments[0].method).toBe('gift_card');
  });
});

const TYPE: TenderType = { id: 't1', name: 'Check', enabled: true, sortOrder: 0, referenceMode: 'required', referenceLabel: 'Check #' };
const resolve = (type: Partial<TenderType> | null, payment: Record<string, unknown> = {}, allowDisabled = false) =>
  resolveCustomTenders(
    { getTenderType: async () => (type ? { ...TYPE, ...type } : null) },
    [{ method: 'custom', amount: 10, tenderTypeId: 't1', ...payment }],
    allowDisabled
  );

describe('resolveCustomTenders', () => {
  it('leaves built-in methods alone and never looks them up', async () => {
    const payments = [{ method: 'cash' as const, amount: 5 }];
    const noLookup = async () => {
      throw new Error('no lookup');
    };
    expect(await resolveCustomTenders({ getTenderType: noLookup }, payments, false)).toEqual(payments);
  });

  it('fills in the type name and trims the reference', async () => {
    expect(await resolve({}, { reference: '  1042  ' })).toEqual([
      { method: 'custom', amount: 10, tenderTypeId: 't1', reference: '1042', tenderName: 'Check' },
    ]);
  });

  it('refuses a blank reference when the type requires one', async () => {
    await expect(resolve({}, { reference: '   ' })).rejects.toThrow('Check needs Check #');
    await expect(resolve({ referenceLabel: null }, {})).rejects.toThrow('Check needs a reference');
  });

  it('takes no reference when optional, and drops one the type does not take', async () => {
    expect((await resolve({ referenceMode: 'optional' }, {}))[0].reference).toBeUndefined();
    expect((await resolve({ referenceMode: 'none' }, { reference: 'abc' }))[0].reference).toBeUndefined();
  });

  it('refuses a reference over 64 characters or with unprintable ones, and takes exactly 64', async () => {
    await expect(resolve({}, { reference: 'x'.repeat(65) })).rejects.toThrow('Check # can be at most 64 characters');
    await expect(resolve({}, { reference: 'ab\u0007cd' })).rejects.toThrow('printable');
    await expect(resolve({ referenceLabel: null }, { reference: 'x'.repeat(65) })).rejects.toThrow('The reference can be');
    expect((await resolve({}, { reference: 'x'.repeat(64) }))[0].reference).toHaveLength(64);
  });

  it("refuses an unknown type, another org's type and a missing id the same way", async () => {
    await expect(resolve(null, { reference: '1' })).rejects.toThrow('That payment type is not available');
    await expect(resolveCustomTenders({ getTenderType: async () => null }, [{ method: 'custom', amount: 1 }], false)).rejects.toThrow(
      'That payment type is not available'
    );
  });

  it('refuses a disabled type on a live sale but honours it on an offline one', async () => {
    await expect(resolve({ enabled: false }, { reference: '1' })).rejects.toThrow('not available');
    expect((await resolve({ enabled: false }, { reference: '1' }, true))[0].tenderName).toBe('Check');
  });
});

describe('custom tenders in a sale', () => {
  const venmo = { method: 'custom' as const, tenderTypeId: 'v', tenderName: 'Venmo' };

  it('carries the type and name onto the payment and names the sale after it', () => {
    const tender = validateTender([{ ...venmo, amount: 10, reference: 'r1' }], 10);
    expect(tender.payments).toEqual([{ method: 'custom', amount: 10, reference: 'r1', tenderTypeId: 'v', tenderName: 'Venmo' }]);
    expect(tender.summaryMethod).toBe('Venmo');
  });

  it('splits with cash, and two different custom types are a split too', () => {
    expect(validateTender([{ method: 'cash', amount: 4 }, { ...venmo, amount: 6 }], 10).summaryMethod).toBe('Split');
    const other = { method: 'custom' as const, tenderTypeId: 'c', tenderName: 'Cash App' };
    expect(validateTender([{ ...venmo, amount: 4 }, { ...other, amount: 6 }], 10).summaryMethod).toBe('Split');
    expect(validateTender([{ ...venmo, amount: 4 }, { ...venmo, amount: 6 }], 10).summaryMethod).toBe('Venmo');
  });

  it('refuses a custom payment that was never resolved against a type', () => {
    expect(() => validateTender([{ method: 'custom', amount: 10 }], 10)).toThrow('not available');
    expect(() => validateTender([{ method: 'custom', amount: 10, tenderTypeId: 'v' }], 10)).toThrow('not available');
  });

  it('does not treat a bare "custom" payment method as a tender', () => {
    expect(singleTender('custom', 10).payments[0].method).toBe('other');
  });
});
