import { describe, it, expect } from 'vitest';
import { findInviteByTokenHash, linkUserToIdentity } from '../systemDb';
import { tenantOrigin } from '../platform/domain';
import config from '../../config';

describe('invite helpers outside hosted Postgres', () => {
  it('finds no invite on a single-org adapter', async () => {
    expect(await findInviteByTokenHash({} as never, 'a'.repeat(64))).toBeNull();
  });

  it('links through the adapter identity store on a single-org adapter', async () => {
    const linkUser = (userId: string, identityId: string) => userId === 'u1' && identityId === 'i1';
    const adapter = { identityStore: () => ({ linkUser }) } as never;

    expect(await linkUserToIdentity(adapter, 'org', 'u1', 'i1')).toBe(true);
    expect(await linkUserToIdentity(adapter, 'org', 'u2', 'i1')).toBe(false);
  });

  it('refuses to build a tenant URL without a platform root domain', () => {
    const saved = config.platform.rootDomain;
    config.platform.rootDomain = '';
    try {
      expect(() => tenantOrigin('grace')).toThrow(/PLATFORM_ROOT_DOMAIN/);
    } finally {
      config.platform.rootDomain = saved;
    }
  });
});
