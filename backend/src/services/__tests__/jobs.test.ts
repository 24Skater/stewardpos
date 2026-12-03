import { describe, it, expect, vi, beforeEach } from 'vitest';

const ORG_A = '1a1a1a1a-0000-4000-8000-00000000000a';
const ORG_B = '1a1a1a1a-0000-4000-8000-00000000000b';
const [ORG_C, ORG_D, ORG_E] = ['c', 'd', 'e'].map((x) => `1a1a1a1a-0000-4000-8000-00000000000${x}`);

const listOrgIds = vi.fn();
vi.mock('../systemDb', () => ({ listOrgIds }));
const getState = vi.fn();
const platformClient = vi.fn();
vi.mock('../platform/entitlements', () => ({ platformClient, PRODUCT: 'pos' }));
vi.mock('../database', () => ({ default: { getAdapter: () => ({}) } }));

const { forEachOrg } = await import('../jobs');
const { PlatformUnavailableError, PlatformClient } = await import('../platform/client');
const { SignJWT, exportJWK, generateKeyPair } = await import('jose');
const { currentOrgId } = await import('../orgContext');

beforeEach(() => {
  listOrgIds.mockReset();
  listOrgIds.mockResolvedValue([ORG_A, ORG_B]);
  getState.mockReset();
  platformClient.mockReset();
  platformClient.mockReturnValue({ getState });
});

describe('forEachOrg', () => {
  it('runs the sweep once per organization, inside that organization', async () => {
    const seen: string[] = [];

    await forEachOrg('test', async () => {
      seen.push(currentOrgId());
    });

    expect(seen).toEqual([ORG_A, ORG_B]);
  });

  it('carries on to the next organization when one fails', async () => {
    const seen: string[] = [];

    await forEachOrg('test', async () => {
      seen.push(currentOrgId());
      if (currentOrgId() === ORG_A) throw new Error('boom');
    });

    expect(seen).toEqual([ORG_A, ORG_B]);
  });
});

describe("forEachOrg requires: 'active'", () => {
  const run = async (requires: 'any' | 'active') => {
    const seen: string[] = [];
    await forEachOrg('test', async () => void seen.push(currentOrgId()), { requires });
    return seen;
  };
  const states = (byOrg: Record<string, string | Error | undefined>) =>
    getState.mockImplementation(async (orgId: string) => {
      const v = byOrg[orgId];
      if (v instanceof Error) throw v;
      return v;
    });

  it('runs ACTIVE and GRACE orgs and skips READ_ONLY, REVOKED and unsubscribed ones', async () => {
    listOrgIds.mockResolvedValue([ORG_A, ORG_B, ORG_C, ORG_D, ORG_E]);
    states({ [ORG_A]: 'ACTIVE', [ORG_B]: 'READ_ONLY', [ORG_C]: 'REVOKED', [ORG_D]: undefined, [ORG_E]: 'GRACE' });

    expect(await run('active')).toEqual([ORG_A, ORG_E]);
  });

  it('follows the entitlement as the client reports it, with no staleness cap of its own', async () => {
    states({ [ORG_A]: 'ACTIVE', [ORG_B]: 'ACTIVE' });

    await run('active');

    expect(getState).toHaveBeenCalledWith(ORG_A, 'pos', { strict: true });
  });

  it('runs an org in its grace period (reported ACTIVE) and skips one past it (reported READ_ONLY) during an outage', async () => {
    states({ [ORG_A]: 'ACTIVE', [ORG_B]: 'READ_ONLY' });

    expect(await run('active')).toEqual([ORG_A]);
  });

  it("runs every org for 'any' without asking the console", async () => {
    states({ [ORG_A]: 'REVOKED' });

    expect(await run('any')).toEqual([ORG_A, ORG_B]);
    expect(getState).not.toHaveBeenCalled();
  });

  it('runs every org when standalone', async () => {
    platformClient.mockReturnValue(null);

    expect(await run('active')).toEqual([ORG_A, ORG_B]);
  });

  it('skips an org whose lookup throws and still runs the others', async () => {
    states({ [ORG_A]: new Error('boom'), [ORG_B]: 'GRACE' });

    expect(await run('active')).toEqual([ORG_B]);
  });

  it('skips every org when the console is unreachable and no sync ever succeeded (fail closed)', async () => {
    states({ [ORG_A]: new PlatformUnavailableError(ORG_A), [ORG_B]: new PlatformUnavailableError(ORG_B) });

    expect(await run('active')).toEqual([]);
  });
});

describe("forEachOrg requires: 'active' through a real client during a console outage", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const T0 = Date.UTC(2026, 0, 1);
  const CONSOLE = 'https://console.example.test';

  const realClient = async () => {
    const { publicKey, privateKey } = await generateKeyPair('EdDSA');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA' };
    let time = T0;
    let down = false;
    const fetch = (async (url: string) => {
      if (down) throw new Error('console unreachable');
      if (String(url).endsWith('jwks.json')) return new Response(JSON.stringify({ keys: [jwk] }));
      const token = await new SignJWT({
        org: { id: ORG_A, slug: 'a', status: 'ACTIVE' },
        entitlements: { pos: { state: 'ACTIVE', limits: {}, expiresAt: null } },
      })
        .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
        .setIssuer(CONSOLE)
        .setAudience('steward-apps')
        .setExpirationTime('5m')
        .sign(privateKey);
      return new Response(JSON.stringify({ token }));
    }) as typeof globalThis.fetch;
    const client = new PlatformClient({ consoleUrl: CONSOLE, serviceToken: 'stw_svc_pos_x', fetch, now: () => time });
    await client.getState(ORG_A, 'pos');
    down = true;
    return { client, setNow: (ms: number) => (time = ms) };
  };

  it('runs the org while paid, in the grace, and skips it once read-only', async () => {
    const { client, setNow } = await realClient();
    platformClient.mockReturnValue(client);
    listOrgIds.mockResolvedValue([ORG_A]);
    const runAt = async (ms: number) => {
      setNow(ms);
      const seen: string[] = [];
      await forEachOrg('test', async () => void seen.push(currentOrgId()), { requires: 'active' });
      return seen;
    };

    expect(await runAt(T0 + 10 * DAY)).toEqual([ORG_A]);
    expect(await runAt(T0 + 35 * DAY)).toEqual([ORG_A]);
    expect(await runAt(T0 + 50 * DAY)).toEqual([]);
  });
});
