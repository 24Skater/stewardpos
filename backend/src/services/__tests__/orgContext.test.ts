import { describe, it, expect } from 'vitest';
import { OrgContextMissingError, currentOrgId, runWithOrg } from '../orgContext';

const ORG_A = '0b0b0b0b-0000-4000-8000-00000000000a';
const ORG_B = '0b0b0b0b-0000-4000-8000-00000000000b';

describe('orgContext', () => {
  it('throws OrgContextMissingError outside runWithOrg', () => {
    expect(() => currentOrgId()).toThrow(OrgContextMissingError);
  });

  it('holds the org across awaits and timers, and nests', async () => {
    await runWithOrg(ORG_A, async () => {
      await Promise.resolve();
      expect(currentOrgId()).toBe(ORG_A);
      await new Promise((resolve) => setTimeout(resolve, 1));
      expect(currentOrgId()).toBe(ORG_A);
      await runWithOrg(ORG_B, async () => expect(currentOrgId()).toBe(ORG_B));
      expect(currentOrgId()).toBe(ORG_A);
    });
    expect(() => currentOrgId()).toThrow(OrgContextMissingError);
  });

  it('keeps concurrent runs apart', async () => {
    const seen = await Promise.all(
      [ORG_A, ORG_B].map((org) =>
        runWithOrg(org, async () => {
          await new Promise((resolve) => setTimeout(resolve, 2));
          return currentOrgId();
        })
      )
    );
    expect(seen).toEqual([ORG_A, ORG_B]);
  });

  it.each(['', 'org-1', `${ORG_A}'; DROP TABLE users; --`, ORG_A.replace(/-/g, ''), ` ${ORG_A}`])(
    'rejects %j before running anything',
    (bad) => {
      let ran = false;
      expect(() =>
        runWithOrg(bad, () => {
          ran = true;
        })
      ).toThrow('not a UUID');
      expect(ran).toBe(false);
    }
  );
});
