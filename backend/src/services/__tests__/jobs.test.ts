import { describe, it, expect, vi, beforeEach } from 'vitest';

const ORG_A = '1a1a1a1a-0000-4000-8000-00000000000a';
const ORG_B = '1a1a1a1a-0000-4000-8000-00000000000b';

const listOrgIds = vi.fn();
vi.mock('../systemDb', () => ({ listOrgIds }));
vi.mock('../database', () => ({ default: { getAdapter: () => ({}) } }));

const { forEachOrg } = await import('../jobs');
const { currentOrgId } = await import('../orgContext');

beforeEach(() => {
  listOrgIds.mockReset();
  listOrgIds.mockResolvedValue([ORG_A, ORG_B]);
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
