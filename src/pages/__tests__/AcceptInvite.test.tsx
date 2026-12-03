import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { acceptInvite } = vi.hoisted(() => ({ acceptInvite: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, authApi: { ...(actual.authApi as object), acceptInvite } };
});

const { ApiClientError } = await import('@/lib/api-client');
const { default: AcceptInvite } = await import('../AcceptInvite');

const TOKEN = 'ab'.repeat(32);

function renderAt(entry: string) {
  render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/accept-invite" element={<AcceptInvite />} />
        <Route path="/login" element={<p>sign in page</p>} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => acceptInvite.mockReset());

describe('AcceptInvite', () => {
  it('sends the fragment token with the chosen password, then goes to sign in', async () => {
    acceptInvite.mockResolvedValue(undefined);
    renderAt(`/accept-invite#token=${TOKEN}`);

    fireEvent.change(await screen.findByLabelText(/password/i), { target: { value: 'a-much-longer-passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: /set password/i }));

    await waitFor(() => expect(acceptInvite).toHaveBeenCalledWith({ token: TOKEN, password: 'a-much-longer-passphrase' }));
    expect(await screen.findByText('sign in page')).toBeTruthy();
  });

  it('shows the server\'s refusal and stays on the form', async () => {
    acceptInvite.mockRejectedValueOnce(new ApiClientError(400, 'This invite link is invalid or has expired'));
    renderAt(`/accept-invite#token=${TOKEN}`);

    fireEvent.change(await screen.findByLabelText(/password/i), { target: { value: 'a-much-longer-passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: /set password/i }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/invalid or has expired/);
  });

  it('removes the token from the address bar but still uses it', async () => {
    acceptInvite.mockResolvedValueOnce(undefined);
    window.history.replaceState(null, '', `/accept-invite#token=${TOKEN}`);
    renderAt(`/accept-invite#token=${TOKEN}`);

    await waitFor(() => expect(window.location.hash).toBe(''));
    fireEvent.change(await screen.findByLabelText(/password/i), { target: { value: 'a-much-longer-passphrase' } });
    fireEvent.click(screen.getByRole('button', { name: /set password/i }));

    await waitFor(() => expect(acceptInvite).toHaveBeenCalledWith({ token: TOKEN, password: 'a-much-longer-passphrase' }));
  });

  it('explains a link with no token instead of showing a form', async () => {
    renderAt('/accept-invite');

    expect((await screen.findByRole('alert')).textContent).toMatch(/incomplete/);
    expect(screen.queryByRole('button', { name: /set password/i })).toBeNull();
  });
});
