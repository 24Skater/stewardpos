import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ServiceUnavailableError, ValidationError } from '../../utils/errors';

/** Stripe is replaced: no network. The constructor records the key it was built with. */
const stripe = vi.hoisted(() => {
  class StripeCardError extends Error {
    payment_intent = { id: 'pi_declined' };
    decline_code = 'insufficient_funds';
    code = 'card_declined';
  }
  const api = {
    customers: { create: vi.fn() },
    setupIntents: { create: vi.fn(), retrieve: vi.fn() },
    paymentIntents: { create: vi.fn() },
  };
  const keys: string[] = [];
  const Ctor = vi.fn(function (this: unknown, key: string) {
    keys.push(key);
    Object.assign(this as object, api);
  });
  return { api, keys, StripeCardError, Ctor };
});
vi.mock('stripe', () => ({ default: Object.assign(stripe.Ctor, { errors: { StripeCardError: stripe.StripeCardError } }) }));

const settings: { current: Record<string, unknown> | null } = { current: null };
vi.mock('../../services/database', () => ({ default: { getAdapter: () => ({ getSettings: async () => settings.current }) } }));

const { resolveRecurring } = await import('../index');
const { StripeRecurring } = await import('../StripeRecurring');
const { OffRecurring } = await import('../OffRecurring');

const orgSettings = (key: string) => ({ config: { terminalCredentials: { stripeSecretKey: key } } });

describe('resolveRecurring', () => {
  beforeEach(() => {
    stripe.keys.length = 0;
  });

  it('builds a client from the current orgs own key every time, never one shared across orgs', async () => {
    settings.current = orgSettings('sk_test_org_a');
    const a = await resolveRecurring();
    await a.createCustomer({ name: 'A', email: null, subscriptionId: 's1' }).catch(() => undefined);
    settings.current = orgSettings('sk_test_org_b');
    const b = await resolveRecurring();
    await b.createCustomer({ name: 'B', email: null, subscriptionId: 's2' }).catch(() => undefined);

    expect(a).not.toBe(b);
    expect(stripe.keys).toEqual(['sk_test_org_a', 'sk_test_org_b']);
  });

  it('is off when the org has no Stripe key', async () => {
    settings.current = { config: {} };
    expect(await resolveRecurring()).toBe(OffRecurring);
    settings.current = null;
    expect(await resolveRecurring()).toBe(OffRecurring);
  });

  it('refuses every call when off', async () => {
    await expect(OffRecurring.createCustomer({ name: 'x', email: null, subscriptionId: 's' })).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(OffRecurring.createSetupIntent('cus')).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(OffRecurring.attachPaymentMethod('seti')).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(OffRecurring.charge('cus', 1, 'k', { paymentMethodRef: 'pm' })).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});

describe('StripeRecurring', () => {
  const port = () => new StripeRecurring('sk_test_x', 'USD');
  beforeEach(() => vi.clearAllMocks());

  it('creates a customer and a setup intent', async () => {
    stripe.api.customers.create.mockResolvedValue({ id: 'cus_1' });
    stripe.api.setupIntents.create.mockResolvedValue({ client_secret: 'seti_secret' });
    expect(await port().createCustomer({ name: 'Ada', email: 'a@x.test', subscriptionId: 's1' })).toBe('cus_1');
    expect(await port().createSetupIntent('cus_1')).toEqual({ clientSecret: 'seti_secret' });
    stripe.api.setupIntents.create.mockResolvedValue({ client_secret: null });
    await expect(port().createSetupIntent('cus_1')).rejects.toBeInstanceOf(ValidationError);
  });

  it('turns a succeeded setup intent into references and refuses an unfinished one', async () => {
    stripe.api.setupIntents.retrieve.mockResolvedValue({ status: 'succeeded', customer: 'cus_1', payment_method: { id: 'pm_1' } });
    expect(await port().attachPaymentMethod('seti_1')).toEqual({ customerRef: 'cus_1', paymentMethodRef: 'pm_1' });
    stripe.api.setupIntents.retrieve.mockResolvedValue({ status: 'requires_payment_method', customer: 'cus_1', payment_method: null });
    await expect(port().attachPaymentMethod('seti_2')).rejects.toBeInstanceOf(ValidationError);
  });

  it('charges off session with the caller idempotency key', async () => {
    stripe.api.paymentIntents.create.mockResolvedValue({ id: 'pi_1', status: 'succeeded' });
    const result = await port().charge('cus_1', 5000, 'renewal:s:2026-03-01', { paymentMethodRef: 'pm_1', metadata: { kind: 'k' } });

    expect(result).toEqual({ status: 'succeeded', paymentIntentId: 'pi_1' });
    expect(stripe.api.paymentIntents.create).toHaveBeenCalledWith(
      expect.objectContaining({ amount: 5000, currency: 'usd', customer: 'cus_1', payment_method: 'pm_1', off_session: true, confirm: true }),
      { idempotencyKey: 'renewal:s:2026-03-01' }
    );
  });

  it('reports processing, other statuses and declines as results, but lets other errors through', async () => {
    stripe.api.paymentIntents.create.mockResolvedValueOnce({ id: 'pi_2', status: 'processing' });
    expect((await port().charge('c', 1, 'k', { paymentMethodRef: 'pm' })).status).toBe('pending');
    stripe.api.paymentIntents.create.mockResolvedValueOnce({ id: 'pi_3', status: 'requires_action', last_payment_error: { code: 'authentication_required' } });
    expect(await port().charge('c', 1, 'k', { paymentMethodRef: 'pm' })).toMatchObject({ status: 'failed', failureReason: 'authentication_required' });
    stripe.api.paymentIntents.create.mockResolvedValueOnce({ id: 'pi_4', status: 'requires_payment_method' });
    expect(await port().charge('c', 1, 'k', { paymentMethodRef: 'pm' })).toMatchObject({ status: 'failed', failureReason: 'requires_payment_method' });
    stripe.api.paymentIntents.create.mockRejectedValueOnce(new stripe.StripeCardError('declined'));
    expect(await port().charge('c', 1, 'k', { paymentMethodRef: 'pm' })).toEqual({ status: 'failed', paymentIntentId: 'pi_declined', failureReason: 'insufficient_funds' });
    stripe.api.paymentIntents.create.mockRejectedValueOnce(new Error('network'));
    await expect(port().charge('c', 1, 'k', { paymentMethodRef: 'pm' })).rejects.toThrow('network');
  });
});
