import { describe, expect, it } from 'vitest';
import {
  assertInvoiceable,
  assertPayable,
  assertVoidable,
  formatInvoiceNumber,
  invoiceEventPayload,
  invoiceFromRow,
  invoiceLineColumns,
  invoiceLineFromRow,
  invoicePaymentFromRow,
  quoteForInvoice,
  statusAfterPayment,
} from '../invoices';
import { ConflictError, ValidationError } from '../../../utils/errors';

const open = { status: 'sent' as const, totalCents: 10_000, paidCents: 4_000 };

describe('invoice rules', () => {
  it('formats numbers with a stable prefix and padding, growing past six digits', () => {
    expect(formatInvoiceNumber(1)).toBe('INV-000001');
    expect(formatInvoiceNumber(123)).toBe('INV-000123');
    expect(formatInvoiceNumber(1_234_567)).toBe('INV-1234567');
  });

  it('accepts a payment up to the balance and no more', () => {
    expect(() => assertPayable(open, 6_000)).not.toThrow();
    expect(() => assertPayable({ ...open, status: 'draft' }, 1)).not.toThrow();
    expect(() => assertPayable(open, 6_001)).toThrow(ValidationError);
  });

  it('refuses bad amounts, void and paid invoices', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => assertPayable(open, bad)).toThrow(ValidationError);
    }
    expect(() => assertPayable({ ...open, status: 'void' }, 1)).toThrow(ConflictError);
    expect(() => assertPayable({ ...open, status: 'paid', paidCents: 10_000 }, 1)).toThrow(ConflictError);
  });

  it('computes the status after a payment', () => {
    expect(statusAfterPayment(10_000, 1)).toBe('partly_paid');
    expect(statusAfterPayment(10_000, 10_000)).toBe('paid');
  });

  it('voids only an unpaid, not-yet-void invoice', () => {
    expect(() => assertVoidable({ status: 'sent', paidCents: 0 }, 0)).not.toThrow();
    expect(() => assertVoidable({ status: 'void', paidCents: 0 }, 0)).toThrow(ConflictError);
    expect(() => assertVoidable({ status: 'sent', paidCents: 1 }, 1)).toThrow(ConflictError);
    expect(() => assertVoidable({ status: 'sent', paidCents: 0 }, 1)).toThrow(ConflictError);
  });

  it('only invoices a positive whole total', () => {
    expect(() => assertInvoiceable(1)).not.toThrow();
    for (const bad of [0, -5, 1.5]) expect(() => assertInvoiceable(bad)).toThrow(ValidationError);
  });

  describe('quoteForInvoice', () => {
    const row = { status: 'sent', customer_id: 'c1', notes: 'n', subtotal_cents: '9000', tax_total_cents: '743', total_cents: '9743', expires_at: null };

    it('reads a quote row in either dialect', () => {
      expect(quoteForInvoice(row, 1)).toEqual({ customerId: 'c1', status: 'sent', notes: 'n', subtotalCents: 9000, taxCents: 743, totalCents: 9743 });
      expect(quoteForInvoice({ ...row, expires_at: new Date(5_000) }, 4_999).totalCents).toBe(9743);
      expect(quoteForInvoice({ ...row, expires_at: 5_000 }, 4_999).totalCents).toBe(9743);
      expect(quoteForInvoice({ ...row, customer_id: null, notes: undefined, tax_total_cents: null, expires_at: undefined }, 1)).toMatchObject({
        customerId: null, notes: null, taxCents: 0,
      });
    });

    it('refuses closed, expired and empty quotes', () => {
      for (const status of ['rejected', 'cancelled', 'completed']) {
        expect(() => quoteForInvoice({ ...row, status }, 1)).toThrow(ConflictError);
      }
      expect(() => quoteForInvoice({ ...row, expires_at: 5_000 }, 5_000)).toThrow(ConflictError);
      expect(() => quoteForInvoice({ ...row, total_cents: 0 }, 1)).toThrow(ValidationError);
    });
  });

  describe('row mappers', () => {
    it('maps an invoice, deriving the balance and display number', () => {
      const invoice = invoiceFromRow({
        id: 'i1', number: '5', customer_id: null, quote_id: null, status: 'paid', issue_date: '2026-01-01', due_date: '2026-01-31',
        subtotal_cents: '800', tax_cents: '80', total_cents: '880', paid_cents: '300', notes: null, created_at: new Date(7),
      });
      expect(invoice).toMatchObject({ number: 5, displayNumber: 'INV-000005', balanceCents: 580, customerName: null, createdAt: 7 });
      expect(invoiceEventPayload(invoice, { extra: 1 })).toMatchObject({ id: 'i1', totalCents: 880, paidCents: 300, extra: 1 });
    });

    it('maps lines and payments, parsing modifier ids', () => {
      expect(invoiceLineFromRow({
        id: 'l', position: 1, service_id: null, product_id: 'p', variant_id: null, modifier_option_ids: '["a","b"]',
        notes: 'x', description: 'd', quantity: '1.50', unit_price_cents: '100', line_total_cents: '150',
      })).toMatchObject({ productId: 'p', modifierOptionIds: ['a', 'b'], quantity: 1.5, lineTotalCents: 150 });
      expect(invoiceLineFromRow({ id: 'l', position: 2, description: 'd', quantity: 1, unit_price_cents: 1, line_total_cents: 1 }))
        .toMatchObject({ serviceId: null, modifierOptionIds: null, notes: null });
      expect(invoicePaymentFromRow({ id: 'p', invoice_id: 'i', method: 'cash', amount_cents: '250', created_at: 9 }))
        .toMatchObject({ amountCents: 250, reference: null, orderId: null, registerId: null, drawerSessionId: null, recordedBy: null, createdAt: 9 });
    });

    it('lays out line columns in INSERT order, storing empty modifier lists as null', () => {
      const line = { description: 'd', quantity: 2, unitPriceCents: 5, lineTotalCents: 10 };
      expect(invoiceLineColumns(line)).toEqual([null, null, null, null, null, 'd', 2, 5, 10]);
      expect(invoiceLineColumns({ ...line, serviceId: 's', productId: 'p', variantId: 'v', notes: 'n', modifierOptionIds: ['a'] }))
        .toEqual(['s', 'p', 'v', '["a"]', 'n', 'd', 2, 5, 10]);
      expect(invoiceLineColumns({ ...line, modifierOptionIds: [] })[3]).toBeNull();
    });
  });
});
