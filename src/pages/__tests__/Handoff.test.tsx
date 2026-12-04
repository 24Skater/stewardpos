import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { handoff, invalidate } = vi.hoisted(() => ({ handoff: vi.fn(), invalidate: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, authApi: { ...(actual.authApi as object), handoff } };
});
vi.mock('@/hooks/queries/useSession', () => ({ useInvalidateSession: () => invalidate }));

const { ApiClientError } = await import('@/lib/api-client');
const { authStore } = await import('@/lib/auth-store');
const { default: Handoff } = await import('../Handoff');

const TOKEN = 'ab'.repeat(32);

function renderAt(entry: string) {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/handoff" element={<Handoff />} />
        <Route path="/admin" element={<p>admin home</p>} />
        <Route path="/login" element={<p>sign in page</p>} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  handoff.mockReset();
  invalidate.mockReset().mockResolvedValue(undefined);
  localStorage.clear();
});

describe('Handoff', () => {
  it('posts the fragment code once, stores the session, clears the address bar and opens the admin', async () => {
    handoff.mockResolvedValue({ token: 'session-token', expiresIn: '24h' });
    window.history.replaceState(null, '', `/handoff#token=${TOKEN}`);
    renderAt(`/handoff#token=${TOKEN}`);

    expect(await screen.findByText('admin home')).toBeTruthy();
    expect(handoff).toHaveBeenCalledTimes(1);
    expect(handoff).toHaveBeenCalledWith(TOKEN);
    expect(authStore.getToken()).toBe('session-token');
    expect(invalidate).toHaveBeenCalled();
    expect(window.location.hash).toBe('');
  });

  it('replaces a session left from an earlier visit', async () => {
    authStore.setToken('old-token', '1h');
    handoff.mockResolvedValue({ token: 'new-token', expiresIn: '24h' });
    renderAt(`/handoff#token=${TOKEN}`);

    await screen.findByText('admin home');
    expect(authStore.getToken()).toBe('new-token');
  });

  it('shows a plain error with a way back when the code is refused, and keeps no session', async () => {
    handoff.mockRejectedValue(new ApiClientError(400, 'This link is invalid or has expired'));
    renderAt(`/handoff#token=${TOKEN}`);

    expect((await screen.findByRole('alert')).textContent).toMatch(/invalid or has expired/);
    expect(authStore.getToken()).toBeNull();
    expect(screen.getByRole('link', { name: /sign in/i })).toBeTruthy();
  });

  it('does not call the server when the link has no code', async () => {
    renderAt('/handoff');

    expect((await screen.findByRole('alert')).textContent).toMatch(/incomplete/);
    await waitFor(() => expect(handoff).not.toHaveBeenCalled());
  });
});
