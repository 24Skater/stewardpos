import Stripe from 'stripe';
import { ValidationError } from '../utils/errors';
import type { CardOnFile, RecurringChargeOptions, RecurringChargeResult, RecurringPort } from './RecurringPort';

/** One instance per use, built from the current org's own key: never keep one across orgs. */
export class StripeRecurring implements RecurringPort {
  readonly enabled = true;
  private readonly stripe: Stripe;

  constructor(secretKey: string, private readonly currency = 'usd') {
    this.stripe = new Stripe(secretKey, { apiVersion: '2026-08-26.dahlia' });
  }

  async createCustomer(input: { name: string; email: string | null; subscriptionId: string }): Promise<string> {
    const customer = await this.stripe.customers.create(
      { name: input.name, email: input.email ?? undefined, metadata: { subscriptionId: input.subscriptionId } },
      { idempotencyKey: `customer:${input.subscriptionId}` }
    );
    return customer.id;
  }

  async createSetupIntent(customerRef: string): Promise<{ clientSecret: string }> {
    const intent = await this.stripe.setupIntents.create({
      customer: customerRef,
      usage: 'off_session',
      payment_method_types: ['card'],
    });
    if (!intent.client_secret) throw new ValidationError('Stripe did not return a client secret');
    return { clientSecret: intent.client_secret };
  }

  async attachPaymentMethod(setupToken: string): Promise<CardOnFile> {
    const intent = await this.stripe.setupIntents.retrieve(setupToken);
    const customerRef = typeof intent.customer === 'string' ? intent.customer : intent.customer?.id;
    const paymentMethodRef = typeof intent.payment_method === 'string' ? intent.payment_method : intent.payment_method?.id;
    if (intent.status !== 'succeeded' || !customerRef || !paymentMethodRef) {
      throw new ValidationError('The card setup was not completed');
    }
    return { customerRef, paymentMethodRef };
  }

  async charge(
    customerRef: string,
    amountCents: number,
    idempotencyKey: string,
    options: RecurringChargeOptions
  ): Promise<RecurringChargeResult> {
    try {
      const intent = await this.stripe.paymentIntents.create(
        {
          amount: amountCents,
          currency: (options.currency ?? this.currency).toLowerCase(),
          customer: customerRef,
          payment_method: options.paymentMethodRef,
          off_session: true,
          confirm: true,
          metadata: options.metadata,
        },
        { idempotencyKey }
      );
      if (intent.status === 'succeeded') return { status: 'succeeded', paymentIntentId: intent.id };
      if (intent.status === 'processing') return { status: 'pending', paymentIntentId: intent.id };
      return { status: 'failed', paymentIntentId: intent.id, failureReason: intent.last_payment_error?.code ?? intent.status };
    } catch (error) {
      // A declined card is an answer, not a fault; anything else (network, key) propagates and the next pass retries.
      if (error instanceof Stripe.errors.StripeCardError) {
        return { status: 'failed', paymentIntentId: error.payment_intent?.id ?? null, failureReason: error.decline_code ?? error.code };
      }
      throw error;
    }
  }
}
