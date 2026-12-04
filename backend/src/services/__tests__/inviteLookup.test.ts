import { describe, it, expect } from 'vitest';
import { findInviteByTokenHash } from '../systemDb';
import { tenantOrigin } from '../platform/domain';
import config from '../../config';

describe('invite helpers outside hosted Postgres', () => {
  it('finds no invite on a single-org adapter', async () => {
    expect(await findInviteByTokenHash({} as never, 'a'.repeat(64))).toBeNull();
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
