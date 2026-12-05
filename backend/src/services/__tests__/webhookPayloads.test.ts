import { describe, expect, it } from 'vitest';
import { EVENT_CATALOG, stripCustomerContact, withOrderCreatedData } from '../outbox';
import { giftCardEventPayload } from '../../adapters/db/giftCardLedger';
import { invoiceEventPayload } from '../../adapters/db/invoices';
import { loyaltyEventPayload } from '../../adapters/db/loyaltyLedger';
import { subscriptionEventPayload } from '../../adapters/db/memberships';
import { purchaseOrderEventPayload } from '../../adapters/db/purchaseOrders';
import { statusChangedPayload } from '../../adapters/db/types';

/** T-59: no event can carry a card number, expiry or security code. */

// A sale paid by card, with everything a processor could report, to prove none of it leaks.
const CARD_ORDER = {
  id: 'o1',
  total: 20,
  customerEmail: 'ada@example.test',
  customerPhone: '+15555550100',
  cardTransactionId: 'pi_3Nabc',
  cardAuthCode: 'A1B2C3',
  cardReceipt: {
    applicationPreferredName: 'Visa Credit',
    last4: '4242',
    pan: '4242424242424242',
    expMonth: 12,
    expYear: 2030,
    cvc: '123',
    applicationCryptogram: 'DEADBEEF01020304',
  },
  items: [],
};

const FIXTURES: Record<keyof typeof EVENT_CATALOG, unknown> = {
  'order.created': withOrderCreatedData(CARD_ORDER),
  'order.refunded': { id: 'r1', originalOrderId: 'o1', returnNumber: 'R-1', total: 5 },
  'customer.created': { id: 'c1', name: 'Ada', email: 'ada@example.test', phone: '+15555550100' },
  'gift_card.issued': giftCardEventPayload({ id: 'g1', last4: '9876', balanceCents: 2500 } as never),
  'gift_card.redeemed': giftCardEventPayload({ id: 'g1', last4: '9876', balanceCents: 1500 } as never, { redeemedCents: 1000 }),
  'gift_card.voided': giftCardEventPayload({ id: 'g1', last4: '9876', balanceCents: 0 } as never, { voidedCents: 1500 }),
  'loyalty.earned': loyaltyEventPayload({ customerId: 'c1', orderId: 'o1', points: 10 } as never, { points: 110, tier: 'silver' } as never),
  'loyalty.redeemed': loyaltyEventPayload({ customerId: 'c1', orderId: 'o1', points: -50, discountCents: 500 } as never, { points: 60, tier: 'silver' } as never),
  'invoice.created': invoiceEventPayload({ id: 'i1', number: 7, displayNumber: 'INV-7', customerId: 'c1', quoteId: null, status: 'open', totalCents: 9000, paidCents: 0 } as never),
  'invoice.paid': invoiceEventPayload({ id: 'i1', number: 7, displayNumber: 'INV-7', customerId: 'c1', quoteId: null, status: 'paid', totalCents: 9000, paidCents: 9000 } as never),
  'invoice.voided': invoiceEventPayload({ id: 'i1', number: 7, displayNumber: 'INV-7', customerId: 'c1', quoteId: null, status: 'void', totalCents: 9000, paidCents: 0 } as never),
  'quote.accepted': { id: 'q1', customerId: 'c1', invoiceId: 'i1', totalCents: 9000 },
  'timeclock.clocked_in': { entryId: 't1', userId: 'u1', userName: 'Sam', clockInAt: '2026-01-01T09:00:00.000Z', clockOutAt: null, isVolunteer: false, eventLabel: null },
  'timeclock.clocked_out': { entryId: 't1', userId: 'u1', userName: 'Sam', clockInAt: '2026-01-01T09:00:00.000Z', clockOutAt: '2026-01-01T17:00:00.000Z', isVolunteer: false, eventLabel: null },
  'purchase_order.sent': purchaseOrderEventPayload({ id: 'p1', displayNumber: 'PO-1', vendorId: 'v1', status: 'sent', totalCents: 1000, lines: [] } as never),
  'purchase_order.received': purchaseOrderEventPayload({ id: 'p1', displayNumber: 'PO-1', vendorId: 'v1', status: 'received', totalCents: 1000, lines: [] } as never),
  'order.status_changed': statusChangedPayload({ id: 'o1', external_source: 'shop', external_id: 'A-1', pickup_code: 'K7M2QX', paid: 1 }, 'SUBMITTED', 'READY'),
  'subscription.renewed': subscriptionEventPayload({ id: 's1', customerId: 'c1', planId: 'pl1', status: 'active', currentPeriodStart: '2026-01-01', nextRenewalAt: '2026-02-01' } as never),
  'subscription.past_due': subscriptionEventPayload({ id: 's1', customerId: 'c1', planId: 'pl1', status: 'past_due', currentPeriodStart: '2026-01-01', nextRenewalAt: '2026-02-01' } as never),
  'subscription.cancelled': subscriptionEventPayload({ id: 's1', customerId: 'c1', planId: 'pl1', status: 'cancelled', currentPeriodStart: '2026-01-01', nextRenewalAt: null } as never),
};

const SENSITIVE_KEY = /^(pan|cardNumber|exp|expiry|expiration|exp_?month|exp_?year|expMonth|expYear|cvc|cvv|cvv2|securityCode|cardReceipt|cardAuthCode)$/i;
const PAN_RUN = /\d(?:[ -]?\d){12,18}/;

/** Every path in `value` that looks like a PAN, expiry or CVC. Timestamps (keys ending in At) are skipped. */
function sensitivePaths(value: unknown, path = '$', key = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => sensitivePaths(v, `${path}[${i}]`, key));
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => [
      ...(SENSITIVE_KEY.test(k) ? [`${path}.${k} (key)`] : []),
      ...sensitivePaths(v, `${path}.${k}`, k),
    ]);
  }
  if (/(At|Date)$/.test(key)) return [];
  return PAN_RUN.test(String(value)) ? [`${path} (value)`] : [];
}

describe('webhook payloads never carry card data', () => {
  it('has a fixture for every event in the catalog', () => {
    expect(Object.keys(FIXTURES).sort()).toEqual(Object.keys(EVENT_CATALOG).sort());
  });

  it.each(Object.entries(FIXTURES))('%s has no PAN, expiry or CVC', (_type, payload) => {
    expect(sensitivePaths(JSON.parse(JSON.stringify(payload)))).toEqual([]);
  });

  it('the scanner itself catches a PAN, an expiry key and a spaced card number', () => {
    expect(sensitivePaths({ a: '4242424242424242' })).toHaveLength(1);
    expect(sensitivePaths({ a: '4242 4242 4242 4242' })).toHaveLength(1);
    expect(sensitivePaths({ expiry: '12/30', cvc: '123' })).toHaveLength(2);
  });

  it('order.created keeps only brand, last 4 and the processor reference', () => {
    const data = withOrderCreatedData(CARD_ORDER) as unknown as Record<string, unknown>;
    expect(data.card).toEqual({ brand: 'Visa Credit', last4: '4242', reference: 'pi_3Nabc' });
    expect(data).not.toHaveProperty('cardReceipt');
    expect(data).not.toHaveProperty('cardAuthCode');
  });

  it('order.created ignores a last4 that is not four digits', () => {
    const data = withOrderCreatedData({ id: 'o', cardReceipt: { last4: '4242424242424242' } });
    expect(data.card).toEqual({ brand: null, last4: null, reference: null });
  });

  it('order.created carries a donation-only sale as a single donation line', () => {
    const data = withOrderCreatedData({
      id: 'o',
      items: [{ kind: 'donation', nameSnapshot: 'Donation', quantity: 1, lineTotal: 5 }],
    });
    expect(data.lines.map((l) => l.kind)).toEqual(['donation']);
  });

  it('order.created labels each line as an item or a donation', () => {
    const data = withOrderCreatedData({
      id: 'o',
      items: [
        { kind: 'item', nameSnapshot: 'Tea', quantity: 1, lineTotal: 5 },
        { kind: 'donation', nameSnapshot: 'Donation', quantity: 1, lineTotal: 2 },
        { nameSnapshot: 'Old line', quantity: 1, lineTotal: 1 },
      ],
    });
    expect(data.lines.map((l) => [l.kind, l.name])).toEqual([['item', 'Tea'], ['donation', 'Donation'], ['item', 'Old line']]);
  });

  it('order.created has no card block for a cash sale', () => {
    expect(withOrderCreatedData({ id: 'o' }).card).toBeNull();
  });
});

describe('stripCustomerContact', () => {
  it('removes email and phone at any depth and leaves the rest', () => {
    const data = withOrderCreatedData(CARD_ORDER);
    const stripped = JSON.stringify(stripCustomerContact(data));
    expect(stripped).not.toContain('ada@example.test');
    expect(stripped).not.toContain('5555550100');
    expect(stripCustomerContact({ a: [{ email: 'x', keep: 1 }], phone: 'p' })).toEqual({ a: [{ keep: 1 }] });
    expect(JSON.parse(stripped).card).toEqual({ brand: 'Visa Credit', last4: '4242', reference: 'pi_3Nabc' });
  });
});
