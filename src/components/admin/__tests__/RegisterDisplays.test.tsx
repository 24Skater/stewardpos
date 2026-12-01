import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CustomerDisplay } from '@/lib/api/display';

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), setTouch: vi.fn(), revoke: vi.fn() }));
vi.mock('@/lib/api/display', () => ({ displayApi: api }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

import RegisterDisplays from '../RegisterDisplays';

const paired: CustomerDisplay = { id: 'd1', registerId: 'r1', isTouch: false, status: 'paired', pairingExpiresAt: null, createdAt: 1, enrolledAt: 2 };
const waiting: CustomerDisplay = { id: 'd2', registerId: 'r1', isTouch: true, status: 'waiting', pairingExpiresAt: 99, createdAt: 3, enrolledAt: null };

function renderDialog(onClose = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RegisterDisplays registerId="r1" registerCode="MAIN-01" onClose={onClose} />
    </QueryClientProvider>
  );
  return onClose;
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  api.list.mockResolvedValue([paired, waiting]);
});

describe('RegisterDisplays', () => {
  it('lists the displays with their state', async () => {
    renderDialog();

    expect(await screen.findByText('Display 1')).toBeInTheDocument();
    expect(screen.getByText('Paired')).toBeInTheDocument();
    expect(screen.getByText('Waiting for code')).toBeInTheDocument();
  });

  it('says when there are none', async () => {
    api.list.mockResolvedValue([]);

    renderDialog();

    expect(await screen.findByText('No displays yet.')).toBeInTheDocument();
  });

  it('adds a display and shows its code once', async () => {
    api.create.mockResolvedValue({ display: waiting, code: 'ABCD2345', formattedCode: 'ABCD-2345', expiresAt: Date.now() + 60_000 });
    renderDialog();
    await screen.findByText('Display 1');

    fireEvent.click(screen.getByLabelText('New display is a touch screen'));
    fireEvent.click(screen.getByRole('button', { name: 'Add display' }));

    expect(await screen.findByText('ABCD-2345')).toBeInTheDocument();
    expect(api.create).toHaveBeenCalledWith('r1', true);
  });

  it('switches a display to touch and revokes one', async () => {
    api.setTouch.mockResolvedValue({ ...paired, isTouch: true });
    api.revoke.mockResolvedValue(undefined);
    renderDialog();
    await screen.findByText('Display 1');

    fireEvent.click(screen.getAllByRole('switch', { name: 'Touch screen' })[0]);
    await waitFor(() => expect(api.setTouch).toHaveBeenCalledWith('r1', 'd1', true));

    fireEvent.click(screen.getByRole('button', { name: 'Revoke display 1' }));
    await waitFor(() => expect(api.revoke).toHaveBeenCalledWith('r1', 'd1'));
  });

  it('reports failures', async () => {
    api.create.mockRejectedValue(new Error('no'));
    api.setTouch.mockRejectedValue(new Error('no'));
    api.revoke.mockRejectedValue(new Error('no'));
    renderDialog();
    await screen.findByText('Display 1');

    fireEvent.click(screen.getByRole('button', { name: 'Add display' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Could not create a pairing code' })));
    fireEvent.click(screen.getAllByRole('switch', { name: 'Touch screen' })[0]);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Could not update the display' })));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke display 1' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Could not revoke the display' })));
  });

  it('closes', async () => {
    const onClose = renderDialog();
    await screen.findByText('Display 1');

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    expect(onClose).toHaveBeenCalled();
  });
});
