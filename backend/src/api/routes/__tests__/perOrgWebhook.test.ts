import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';

/** T-51: each org has its own webhook URL, verified with that org's own secret. */

const ORG_A = '1a1a1a1a-0000-4000-8000-00000000000a';
const ORG_B = '1a1a1a1a-0000-4000-8000-00000000000b';
const DEFAULT = '00000000-0000-0000-0000-000000000001';
const SECRETS: Record<string, string> = { [ORG_A]: 'whsec_org_a', [ORG_B]: 'whsec_org_b', [DEFAULT]: 'whsec_default' };

const { currentOrgId } = await import('../../../services/orgContext');
const claims: string[] = [];
const orgExists = vi.fn();

vi.mock('../../../services/database', () => ({
  default: {
    getAdapter: () => ({
      getSettings: async () => ({ config: { terminalCredentials: { stripeWebhookSecret: SECRETS[currentOrgId()] } } }),
      claimWebhookEvent: async () => {
        claims.push(currentOrgId());
        return true;
      },
      markWebhookEventHandled: async () => undefined,
      getPaymentAttemptByChargeId: async () => ({ id: 'att-1', status: 'pending' }),
      updatePaymentAttempt: async () => ({}),
    }),
  },
}));
vi.mock('../../../services/systemDb', () => ({ orgExists }));

const { default: app } = await import('../../../app');
const { default: config } = await import('../../../config');

function signed(secret: string) {
  const body = JSON.stringify({ id: 'evt_1', object: 'event', type: 'payment_intent.succeeded', data: { object: { id: 'pi_1' } } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return { body, header: `t=${t},v1=${v1}` };
}

const post = (path: string, secret: string) => {
  const { body, header } = signed(secret);
  return request(app).post(path).set('Content-Type', 'application/json').set('stripe-signature', header).send(body);
};

beforeEach(() => {
  claims.length = 0;
  orgExists.mockReset();
  orgExists.mockImplementation(async (_adapter: unknown, id: string) => id === ORG_A || id === ORG_B);
});

describe('/api/webhooks/:orgId/:provider', () => {
  it('verifies and handles inside the named org, with that org secret', async () => {
    const response = await post(`/api/webhooks/${ORG_B}/stripe`, SECRETS[ORG_B]);

    expect(response.status).toBe(200);
    expect(claims).toEqual([ORG_B]);
  });

  it('refuses another org secret on this org URL', async () => {
    const response = await post(`/api/webhooks/${ORG_A}/stripe`, SECRETS[ORG_B]);

    expect(response.status).toBe(400);
    expect(claims).toEqual([]);
  });

  it('answers unknown and malformed orgs identically, without handling anything', async () => {
    const unknown = await post('/api/webhooks/1a1a1a1a-0000-4000-8000-0000000000ff/stripe', SECRETS[ORG_A]);
    const malformed = await post('/api/webhooks/not-a-uuid/stripe', SECRETS[ORG_A]);
    const nil = await post('/api/webhooks/00000000-0000-0000-0000-000000000000/stripe', SECRETS[ORG_A]);

    for (const r of [unknown, malformed, nil]) {
      expect(r.status).toBe(404);
      expect(r.body).toEqual({ error: 'Unknown organization' });
    }
    expect(orgExists).toHaveBeenCalledTimes(3);
    expect(claims).toEqual([]);
  });

  it('keeps the old path working for the default org', async () => {
    const response = await post('/api/webhooks/stripe', SECRETS[DEFAULT]);

    expect(response.status).toBe(200);
    expect(claims).toEqual([DEFAULT]);
  });

  describe('when hosted', () => {
    const original = { ...config.platform };
    beforeEach(() => {
      config.platform.rootDomain = 'example.test';
    });
    afterEach(() => {
      Object.assign(config.platform, original);
    });

    it('answers the legacy path like an unknown org, and the per-org path still verifies', async () => {
      const legacy = await post('/api/webhooks/stripe', SECRETS[DEFAULT]);
      const perOrg = await post(`/api/webhooks/${ORG_A}/stripe`, SECRETS[ORG_A]);

      expect(legacy.status).toBe(404);
      expect(legacy.body).toEqual({ error: 'Unknown organization' });
      expect(claims).toEqual([ORG_A]);
      expect(perOrg.status).toBe(200);
    });
  });
});
