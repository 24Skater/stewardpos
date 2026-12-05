import { ValidationError } from '../utils/errors';
import { toCents, toDollars } from './pricing';
import type { DatabaseAdapter } from './database';

/**
 * How a sale was paid for.
 *
 * A sale used to carry one `payment_method` string, so it could only be paid one
 * way — no $20 cash with the rest on a card, and no way to spend a store credit
 * at all, despite refunds being able to issue one.
 *
 * The rule this enforces is simple and worth stating plainly: **the applied
 * amounts must add up to the total.** Not less, which would record a sale as
 * paid when it was not; not more, which would overstate revenue. Cash is the one
 * tender where the customer may hand over more than their share — that surplus
 * is change, and it lives on the order rather than on the payment.
 */

export type TenderMethod = 'cash' | 'card' | 'store_credit' | 'gift_card' | 'zelle' | 'other' | 'membership_credit' | 'custom';

export interface RequestedPayment {
  method: TenderMethod;
  /** Amount applied to the sale. For cash, its share — not what was handed over. */
  amount: number;
  /** A store credit or gift card code, a card transaction id, a Zelle confirmation. */
  reference?: string;
  /** Which of the shop's own payment types a 'custom' payment is. */
  tenderTypeId?: string;
  /** The type's name as it stood at the sale, set by {@link resolveCustomTenders}; never read from the client. */
  tenderName?: string;
}

export interface ValidatedPayment {
  method: TenderMethod;
  amount: number;
  reference?: string;
  tenderTypeId?: string;
  tenderName?: string;
}

export interface ValidatedTender {
  payments: ValidatedPayment[];
  /** What `orders.payment_method` should say: the single method, or 'Split'. */
  summaryMethod: string;
}

const METHOD_LABELS: Record<TenderMethod, string> = {
  cash: 'Cash',
  card: 'Card',
  store_credit: 'Store Credit',
  gift_card: 'Gift Card',
  zelle: 'Zelle',
  other: 'Other',
  membership_credit: 'Membership Credit',
  custom: 'Payment',
};

const MAX_REFERENCE_LENGTH = 64;
const UNPRINTABLE = /\p{C}/u;

/** A reference as stored: trimmed, at most 64 characters, printable only. Too long is refused, never cut short. */
export function cleanReference(raw: string | undefined, label: string): string | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  if (text.length > MAX_REFERENCE_LENGTH) throw new ValidationError(`${label} can be at most ${MAX_REFERENCE_LENGTH} characters`);
  if (UNPRINTABLE.test(text)) throw new ValidationError(`${label} can only have printable characters`);
  return text;
}

/**
 * Look up the shop's payment type behind each 'custom' payment and fill in its name and cleaned reference.
 *
 * An unknown id, another org's id (row-level security hides it) and a disabled type on a live sale all read as
 * the same 400. `allowDisabled` is for a sale rung offline: it already happened, so a type switched off since
 * the register cached it is still honoured.
 */
export async function resolveCustomTenders(
  adapter: Pick<DatabaseAdapter, 'getTenderType'>,
  requested: RequestedPayment[],
  allowDisabled: boolean
): Promise<RequestedPayment[]> {
  return Promise.all(
    requested.map(async (payment) => {
      if (payment.method !== 'custom') return payment;
      const type = payment.tenderTypeId ? await adapter.getTenderType(payment.tenderTypeId) : null;
      if (!type || (!type.enabled && !allowDisabled)) throw new ValidationError('That payment type is not available');
      const reference = type.referenceMode === 'none' ? undefined : cleanReference(payment.reference, type.referenceLabel ?? 'The reference');
      if (type.referenceMode === 'required' && !reference) {
        throw new ValidationError(`${type.name} needs ${type.referenceLabel ?? 'a reference'}`);
      }
      return { ...payment, reference, tenderName: type.name };
    })
  );
}

/**
 * Turn a single legacy `paymentMethod` into one payment covering the whole sale.
 *
 * Every existing caller sends only a method name, so this keeps them working
 * without pretending they described a split.
 */
export function singleTender(method: string, totalDollars: number): ValidatedTender {
  const normalised = method.trim().toLowerCase().replace(/\s+/g, '_');
  // 'custom' needs a type id, which only the payments array can carry; a bare "custom" is just an unknown name.
  const known = normalised !== 'custom' && (Object.keys(METHOD_LABELS) as TenderMethod[]).includes(normalised as TenderMethod)
    ? (normalised as TenderMethod)
    : 'other';

  return {
    payments: [{ method: known, amount: totalDollars }],
    // The caller's own wording is kept: a store may label a tender "Zelle" or
    // something of its own, and a receipt should say what they call it.
    summaryMethod: known === 'zelle' ? METHOD_LABELS.zelle : method,
  };
}

/**
 * Check a split against the priced total.
 *
 * Throws {@link ValidationError} — a 400 — rather than adjusting anything.
 * Silently correcting a mismatch would mean the payment rows disagreed with what
 * the cashier was shown, which is exactly the discrepancy this table exists to
 * make visible.
 */
export function validateTender(
  requested: RequestedPayment[],
  totalDollars: number
): ValidatedTender {
  if (requested.length === 0) {
    throw new ValidationError('A sale needs at least one payment');
  }

  const totalCents = toCents(totalDollars);
  let appliedCents = 0;

  const payments: ValidatedPayment[] = requested.map((payment) => {
    const amountCents = toCents(payment.amount);

    if (!Number.isFinite(payment.amount) || amountCents <= 0) {
      throw new ValidationError(
        `A ${METHOD_LABELS[payment.method] ?? payment.method} payment needs a positive amount`
      );
    }
    if (payment.method === 'store_credit' && !payment.reference) {
      throw new ValidationError('A store credit payment needs its code');
    }
    if (payment.method === 'gift_card' && !payment.reference) {
      throw new ValidationError('A gift card payment needs its code');
    }

    // Only resolveCustomTenders sets the name; a custom payment that skipped it is not one we looked up.
    if (payment.method === 'custom' && (!payment.tenderTypeId || !payment.tenderName)) {
      throw new ValidationError('That payment type is not available');
    }

    appliedCents += amountCents;

    return {
      method: payment.method,
      amount: toDollars(amountCents),
      reference: payment.reference,
      ...(payment.method === 'custom' ? { tenderTypeId: payment.tenderTypeId, tenderName: payment.tenderName } : {}),
    };
  });

  if (appliedCents !== totalCents) {
    const difference = toDollars(Math.abs(appliedCents - totalCents));
    throw new ValidationError(
      appliedCents < totalCents
        ? `Payments are $${difference.toFixed(2)} short of the $${totalDollars.toFixed(2)} total`
        : `Payments exceed the $${totalDollars.toFixed(2)} total by $${difference.toFixed(2)}`
    );
  }

  // Two different custom types are two tenders, so the key is the type, not the method.
  const kinds = new Map(payments.map((p) => [p.tenderTypeId ?? p.method, p.tenderName ?? METHOD_LABELS[p.method]]));
  const summaryMethod = kinds.size === 1 ? [...kinds.values()][0] : 'Split';

  return { payments, summaryMethod };
}

/** The cash share of a tender, for change calculation. */
export function cashPortion(payments: ValidatedPayment[]): number {
  return toDollars(
    payments
      .filter((payment) => payment.method === 'cash')
      .reduce((sum, payment) => sum + toCents(payment.amount), 0)
  );
}

/** The card share of a tender, for checking it against what was actually charged. */
export function cardPortion(payments: ValidatedPayment[]): number {
  return toDollars(
    payments
      .filter((payment) => payment.method === 'card')
      .reduce((sum, payment) => sum + toCents(payment.amount), 0)
  );
}
