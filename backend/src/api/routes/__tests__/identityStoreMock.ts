import { vi } from 'vitest';
import type { LoginIdentity } from '../../../adapters/db/types';

/**
 * The SQLite identity store (adapters/db/sqliteIdentities.ts) as a route test fakes it: sign-in reads the
 * identity (T-62b), which these tests derive from the same legacy-shaped user their `getUserByEmail` mock
 * returns, so each test still arranges one user. Pass the result as the mock adapter's `identityStore()`.
 */
export function identityStoreOver(getUser: (email: string) => Promise<Record<string, unknown> | null>) {
  return {
    findLoginIdentity: vi.fn(async (email: string): Promise<LoginIdentity | null> => {
      const user = await getUser(email);
      if (!user) return null;
      const membership = { orgId: String(user.orgId ?? '00000000-0000-0000-0000-000000000001'), userId: String(user.id) };
      return {
        id: String(user.identityId ?? 'identity-1'),
        email: String(user.email),
        passwordHash: user.passwordHash as string,
        passwordFailedCount: Number(user.passwordFailedCount ?? 0),
        passwordLockedUntil: (user.passwordLockedUntil as number | null | undefined) ?? null,
        mustChangePassword: user.mustChangePassword === true,
        sessionVersion: Number(user.sessionVersion ?? 0),
        memberships: user.status === 'active' ? [membership] : [],
        inactiveMemberships: user.status === 'active' ? [] : [membership],
      };
    }),
    recordPasswordFailure: vi.fn(),
    clearPasswordFailures: vi.fn(),
    setPassword: vi.fn(),
    authState: vi.fn(async () => ({ sessionVersion: 0, mustChangePassword: false })),
    lockouts: vi.fn(async () => new Map<string, number | null>()),
    ensureForUser: vi.fn(async () => 'identity-1'),
  };
}
