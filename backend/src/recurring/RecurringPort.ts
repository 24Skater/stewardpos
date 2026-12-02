/**
 * Card-on-file billing, behind a port so the renewal job never talks to a processor directly.
 * Only processor references cross this boundary (`cus_...`, `pm_...`, a setup token); card data
 * goes from the member's browser straight to the processor and never reaches this server.
 */

export interface CardOnFile {
  customerRef: string;
  paymentMethodRef: string;
}

export interface RecurringChargeOptions {
  paymentMethodRef: string;
  currency?: string;
  metadata?: Record<string, string>;
}

/** `pending` means the processor has not decided; the inbound webhook records it when it does. */
export interface RecurringChargeResult {
  status: 'succeeded' | 'failed' | 'pending';
  paymentIntentId: string | null;
  failureReason?: string;
}

export interface RecurringPort {
  /** False for the placeholder used when no processor is configured. */
  readonly enabled: boolean;
  createCustomer(input: { name: string; email: string | null; subscriptionId: string }): Promise<string>;
  /** A client secret the browser confirms with the member's card; the confirmed id is the setup token. */
  createSetupIntent(customerRef: string): Promise<{ clientSecret: string }>;
  /** Turns a confirmed setup token into the references to keep. */
  attachPaymentMethod(setupToken: string): Promise<CardOnFile>;
  /** The same idempotency key always yields the same outcome, so a retry never charges twice. */
  charge(
    customerRef: string,
    amountCents: number,
    idempotencyKey: string,
    options: RecurringChargeOptions
  ): Promise<RecurringChargeResult>;
}
