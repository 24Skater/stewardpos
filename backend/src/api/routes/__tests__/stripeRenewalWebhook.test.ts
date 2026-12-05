import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';

/**
 * Stripe events about membership renewals, through the real app on the per-org route. Recording itself is
 * tested with the service; here the question is routing and deduplication on `webhook_events`.
 */

const SECRET = 'whsec_test_secret';
const ORG = '00000000-0000-0000-0000-000000000001';

const getSettings = vi.fn();
const claimWebhookEvent = vi.fn();
const markWebhookEventHandled = vi.fn();
const getPaymentAttemptByChargeId = vi.fn();
const recordRenewalPayment = vi.fn();

vi.mock('../../../services/database', () => ({
  default: { getAdapter: () => ({ getSettings, claimWebhookEvent, markWebhookEventHandled, getPaymentAttemptByChargeId }) },
}));
vi.mock('../../../services/systemDb', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/systemDb')>()),
  orgExists: async () => true,
}));
vi.mock('../../../services/membershipCards', () => ({
  RENEWAL_METADATA_KIND: 'membership_renewal',
  recordRenewalPayment: (...args: unknown[]) => recordRenewalPayment(...args),
}));

const { default: app } = await import('../../../app');

function post(payload: unknown) {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex');
  return request(app)
    .post(`/api/webhooks/${ORG}/stripe`)
    .set('Content-Type', 'application/json')
    .set('stripe-signature', `t=${timestamp},v1=${signature}`)
    .send(body);
}

const event = (type: string, object: Record<string, unknown>, id = 'evt_r1') => ({ id, object: 'event', type, data: { object } });
const renewalIntent = { id: 'pi_1', amount_received: 5000, metadata: { kind: 'membership_renewal', invoiceId: 'inv-1', subscriptionId: 'sub-1' } };

beforeEach(() => {
  vi.clearAllMocks();
  getSettings.mockResolvedValue({ config: { terminalCredentials: { stripeWebhookSecret: SECRET } } });
  claimWebhookEvent.mockResolvedValue(true);
  markWebhookEventHandled.mockResolvedValue(undefined);
  recordRenewalPayment.mockResolvedValue(true);
});

describe('membership renewal events', () => {
  it('records a succeeded renewal payment intent against its invoice', async () => {
    const res = await post(event('payment_intent.succeeded', renewalIntent));

    expect(res.status).toBe(200);
    expect(recordRenewalPayment).toHaveBeenCalledWith('inv-1', 'pi_1', 5000);
    expect(getPaymentAttemptByChargeId).not.toHaveBeenCalled();
  });

  it('ignores a replayed event: the claim on webhook_events fails, nothing is recorded', async () => {
    claimWebhookEvent.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await post(event('payment_intent.succeeded', renewalIntent));
    const replay = await post(event('payment_intent.succeeded', renewalIntent));

    expect(replay.body).toMatchObject({ duplicate: true });
    expect(recordRenewalPayment).toHaveBeenCalledTimes(1);
  });

  it('leaves an ordinary payment intent to the terminal path', async () => {
    getPaymentAttemptByChargeId.mockResolvedValue(null);
    await post(event('payment_intent.succeeded', { id: 'pi_terminal', metadata: {} }, 'evt_t1'));
    expect(recordRenewalPayment).not.toHaveBeenCalled();
  });

  it('acknowledges invoice.payment_failed without changing anything', async () => {
    const res = await post(event('invoice.payment_failed', { id: 'in_1' }, 'evt_f1'));

    expect(res.status).toBe(200);
    expect(markWebhookEventHandled).toHaveBeenCalledWith('evt_f1');
    expect(recordRenewalPayment).not.toHaveBeenCalled();
  });
});
