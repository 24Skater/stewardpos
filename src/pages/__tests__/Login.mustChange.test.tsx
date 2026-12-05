import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * A provisioned administrator signs in on a temporary password and is asked for a new one before
 * anything else: the form turns into "choose a new password" and calls the change endpoint with the
 * password they just typed.
 */
const { login, changePassword } = vi.hoisted(() => ({ login: vi.fn(), changePassword: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, authApi: { ...(actual.authApi as object), login, changePassword } };
});

const { default: Login } = await import('../Login');

function renderLogin() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Login />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  login.mockReset();
  changePassword.mockReset();
});

describe('Login with a temporary password', () => {
  it('asks for a new password, then changes it using the one just typed', async () => {
    login.mockResolvedValue({ token: 't', expiresIn: '1h', mustChangePassword: true, user: {} });
    changePassword.mockResolvedValue({ token: 'renewed-token', expiresIn: '24h' });
    renderLogin();

    fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'pastor@example.org' } });
    fireEvent.change(await screen.findByLabelText(/^password/i), { target: { value: 'temporary-secret' } });
    fireEvent.click(await screen.findByRole('button', { name: /sign in/i }));

    fireEvent.change(await screen.findByLabelText(/new password/i), { target: { value: 'a-much-longer-passphrase' } });
    fireEvent.click(await screen.findByRole('button', { name: /save and continue/i }));

    await waitFor(() =>
      expect(changePassword).toHaveBeenCalledWith({ currentPassword: 'temporary-secret', newPassword: 'a-much-longer-passphrase' })
    );
  });
});
