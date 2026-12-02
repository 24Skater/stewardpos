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
const { PlatformUnavailableError } = await import('../platform/client');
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

  it('bounds how stale a cached answer may be', async () => {
    states({ [ORG_A]: 'ACTIVE', [ORG_B]: 'ACTIVE' });

    await run('active');

    expect(getState).toHaveBeenCalledWith(ORG_A, 'pos', { maxStaleMs: 15 * 60 * 1000 });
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

  it('skips every org when the console is unreachable and nothing fresh is cached (fail closed)', async () => {
    states({ [ORG_A]: new PlatformUnavailableError(ORG_A), [ORG_B]: new PlatformUnavailableError(ORG_B) });

    expect(await run('active')).toEqual([]);
  });
});
