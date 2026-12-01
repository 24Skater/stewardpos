import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/** Admin: pair a display (code shown once), flip touch, revoke. */
const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), setTouch: vi.fn(), revoke: vi.fn() }));
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  displayApi: api,
}));

const CustomerDisplaysDialog = (await import('../CustomerDisplaysDialog')).default;

const device = (over: Record<string, unknown> = {}) => ({
  id: 'd1', registerId: 'r1', isTouch: false, paired: true, pairingExpiresAt: null, createdAt: 1, ...over,
});

function show(canWrite = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CustomerDisplaysDialog registerId="r1" registerCode="R1" open canWrite={canWrite} onOpenChange={() => undefined} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.list.mockResolvedValue([device()]);
});

describe('CustomerDisplaysDialog', () => {
  it('lists displays and flips the touch switch', async () => {
    api.setTouch.mockResolvedValue(device({ isTouch: true }));
    show();
    fireEvent.click(await screen.findByRole('switch', { name: 'Touch screen for display 1' }));
    await waitFor(() => expect(api.setTouch).toHaveBeenCalledWith('d1', true));
  });

  it('creates a display with the touch choice and shows the code once', async () => {
    api.create.mockResolvedValue(device({ id: 'd2', paired: false, code: 'ABCD2345', formattedCode: 'ABCD-2345' }));
    show();
    await screen.findByText('Display 1', { exact: false });
    fireEvent.click(screen.getByRole('switch', { name: 'New display is a touch screen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add display' }));
    expect(await screen.findByText('ABCD-2345')).toBeTruthy();
    expect(api.create).toHaveBeenCalledWith({ registerId: 'r1', isTouch: true });
  });

  it('revokes a display', async () => {
    api.revoke.mockResolvedValue(undefined);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(api.revoke.mock.calls[0][0]).toBe('d1'));
  });

  it('offers no changes without registers:write', async () => {
    show(false);
    await screen.findByText('Display 1', { exact: false });
    expect(screen.queryByRole('button', { name: 'Add display' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
    expect(screen.getByRole('switch', { name: 'Touch screen for display 1' }).hasAttribute('disabled')).toBe(true);
  });
});
