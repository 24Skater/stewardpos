import { describe, it, expect, vi, beforeEach } from 'vitest';

const get = vi.fn();
const refresh = vi.fn();
vi.mock('@/lib/api-client', async (orig) => ({
  ...(await orig<typeof import('@/lib/api-client')>()),
  apiClient: { get: (...a: unknown[]) => get(...a), post: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('@/lib/api/auth', () => ({ authApi: { refresh: () => refresh() } }));

import { getCurrentSession, clearSessionCache } from '@/lib/auth';
import { authStore } from '@/lib/auth-store';
import { ApiClientError } from '@/lib/api-client';

/** T-41: losing the connection must not sign an offline till out. */
describe('session handling with no connection', () => {
  beforeEach(() => {
    localStorage.clear();
    clearSessionCache();
    authStore.setToken('a.b.c', '1h');
    get.mockReset();
    refresh.mockReset();
  });

  it('keeps the token when the session check cannot reach the server', async () => {
    get.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await getCurrentSession()).toBeNull();
    expect(authStore.getToken()).toBe('a.b.c');
  });

  it('still drops the token when the server refuses the session', async () => {
    get.mockRejectedValue(new ApiClientError(401, 'expired'));
    expect(await getCurrentSession()).toBeNull();
    expect(authStore.getToken()).toBeNull();
  });

  it('keeps the token when a refresh cannot reach the server', async () => {
    refresh.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await authStore.refreshToken()).toBe(false);
    expect(authStore.getToken()).toBe('a.b.c');
  });

  it('drops the token when the server refuses a refresh', async () => {
    refresh.mockRejectedValue(new ApiClientError(401, 'expired'));
    expect(await authStore.refreshToken()).toBe(false);
    expect(authStore.getToken()).toBeNull();
  });
});
