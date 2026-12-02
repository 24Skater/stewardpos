import { describe, it, expect, vi, beforeEach } from 'vitest';

const ORG_A = '1a1a1a1a-0000-4000-8000-00000000000a';
const ORG_B = '1a1a1a1a-0000-4000-8000-00000000000b';

const listOrgIds = vi.fn();
vi.mock('../systemDb', () => ({ listOrgIds }));
const platformClient = vi.fn();
const checkEntitlement = vi.fn();
vi.mock('../platform/entitlements', () => ({ platformClient, checkEntitlement }));
vi.mock('../database', () => ({ default: { getAdapter: () => ({}) } }));

const { forEachOrg } = await import('../jobs');
const { currentOrgId } = await import('../orgContext');

beforeEach(() => {
  listOrgIds.mockReset();
  listOrgIds.mockResolvedValue([ORG_A, ORG_B]);
  platformClient.mockReset();
  platformClient.mockReturnValue({});
  checkEntitlement.mockReset();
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
  const decide = (byOrg: Record<string, unknown>) =>
    checkEntitlement.mockImplementation(async (orgId: string) => {
      const d = byOrg[orgId];
      if (d instanceof Error) throw d;
      return d;
    });

  it('runs ACTIVE orgs and skips READ_ONLY and REVOKED ones', async () => {
    listOrgIds.mockResolvedValue([ORG_A, ORG_B, 'c']);
    decide({
      [ORG_A]: { allow: true, state: 'ACTIVE' },
      [ORG_B]: { allow: false, reason: 'read_only' },
      c: { allow: false, reason: 'revoked' },
    });

    expect(await run('active')).toEqual([ORG_A]);
    expect(checkEntitlement).toHaveBeenCalledWith(ORG_A, true);
  });

  it("runs every org for 'any' without asking the console", async () => {
    decide({ [ORG_A]: { allow: false, reason: 'revoked' } });

    expect(await run('any')).toEqual([ORG_A, ORG_B]);
    expect(checkEntitlement).not.toHaveBeenCalled();
  });

  it('runs every org when standalone', async () => {
    platformClient.mockReturnValue(null);

    expect(await run('active')).toEqual([ORG_A, ORG_B]);
    expect(checkEntitlement).not.toHaveBeenCalled();
  });

  it('skips an org whose lookup throws and still runs the others', async () => {
    decide({ [ORG_A]: new Error('boom'), [ORG_B]: { allow: true, state: 'GRACE' } });

    expect(await run('active')).toEqual([ORG_B]);
  });

  it('skips every org when the console is unreachable and nothing is cached (fail closed)', async () => {
    decide({ [ORG_A]: { allow: true, state: null }, [ORG_B]: { allow: true, state: null } });

    expect(await run('active')).toEqual([]);
  });
});
