import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/** The counter pickup screen: lookup (shared codes list every match), status steps, tender for unpaid orders. */

const pickupApi = { list: vi.fn(), move: vi.fn(), pay: vi.fn(), cardCharge: vi.fn(), cardTerminal: vi.fn() };
const adminApi = { settings: { get: vi.fn() } };
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, pickupApi, adminApi };
});

const ZELLE = { id: 't-zelle', name: 'Zelle', enabled: true, sortOrder: 0, referenceMode: 'optional', referenceLabel: 'Confirmation #', cashierNote: 'Send to 555-0100' };
const CHECK = { id: 't-check', name: 'Check', enabled: true, sortOrder: 1, referenceMode: 'required', referenceLabel: 'Check #', cashierNote: null };

const { default: Pickup } = await import('../Pickup');

const order = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  fulfillmentStatus: 'READY',
  pickupCode: 'ABC234',
  customerName: 'Ada',
  paid: true,
  total: 11,
  items: [{ id: 'i1', quantity: 2, nameSnapshot: 'Tea' }],
  externalSource: 'shop',
  ...extra,
});

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Pickup />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  Object.values(pickupApi).forEach((fn) => fn.mockReset());
  pickupApi.cardTerminal.mockResolvedValue({ available: false });
  adminApi.settings.get.mockReset();
  adminApi.settings.get.mockResolvedValue({ tenderTypes: [] });
});

describe('Pickup', () => {
  it('lists what is waiting and shows an empty message when nothing is', async () => {
    pickupApi.list.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('No orders are waiting at the counter.')).toBeInTheDocument();
    expect(pickupApi.list).toHaveBeenCalledWith('');
  });

  it('lists every order sharing a code and warns the cashier to choose', async () => {
    pickupApi.list.mockResolvedValueOnce([]).mockResolvedValueOnce([order('o1'), order('o2', { customerName: 'Bob' })]);
    renderPage();
    await screen.findByText('No orders are waiting at the counter.');

    fireEvent.change(screen.getByLabelText('Code, name or phone'), { target: { value: 'abc234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));

    expect(await screen.findByText('2 orders match. Check the name and items before handing one over.')).toBeInTheDocument();
    expect(screen.getByText(/Bob/)).toBeInTheDocument();
    expect(pickupApi.list).toHaveBeenLastCalledWith('abc234');
  });

  it('moves a ready order to awaiting pickup', async () => {
    pickupApi.list.mockResolvedValue([order('o1')]);
    pickupApi.move.mockResolvedValue(order('o1', { fulfillmentStatus: 'AWAITING_PICKUP' }));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Awaiting pickup' }));

    await waitFor(() => expect(pickupApi.move).toHaveBeenCalledWith('o1', 'AWAITING_PICKUP'));
  });

  it('marks a paid order picked up and then completed', async () => {
    pickupApi.list.mockResolvedValue([order('o1')]);
    pickupApi.move.mockResolvedValue(order('o1'));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Mark picked up' }));

    await waitFor(() => expect(pickupApi.move.mock.calls).toEqual([['o1', 'PICKED_UP'], ['o1', 'COMPLETED']]));
  });

  it('shows a move failure after the reload', async () => {
    pickupApi.list.mockResolvedValue([order('o1')]);
    pickupApi.move.mockRejectedValue(new Error('This order was changed by someone else'));
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Mark picked up' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('changed by someone else');
  });

  it('offers payment, not hand-over, for an unpaid order and sends the order total as cash', async () => {
    pickupApi.list.mockResolvedValue([order('o1', { paid: false })]);
    pickupApi.pay.mockResolvedValue(order('o1'));
    renderPage();
    await screen.findByText('Unpaid');
    expect(screen.queryByRole('button', { name: 'Mark picked up' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Take payment' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Take payment' })[1]);

    await waitFor(() => expect(pickupApi.pay).toHaveBeenCalledWith('o1', { payments: [{ method: 'cash', amount: 11 }], cashTendered: 11 }));
    await waitFor(() => expect(pickupApi.list).toHaveBeenCalledTimes(2));
  });

  it('asks for a confirmation on a non-cash tender and refuses short cash', async () => {
    pickupApi.list.mockResolvedValue([order('o1', { paid: false })]);
    pickupApi.pay.mockResolvedValue(order('o1'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Take payment' }));

    fireEvent.change(screen.getByLabelText('Cash handed over'), { target: { value: '5' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Take payment' })[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent('Cash handed over must cover the total');

    fireEvent.click(screen.getByTestId('pay-method-other'));
    fireEvent.click(screen.getAllByRole('button', { name: 'Take payment' })[1]);
    expect(await screen.findByText('Enter the code or confirmation for this tender')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Confirmation'), { target: { value: 'z-9' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Take payment' })[1]);
    await waitFor(() => expect(pickupApi.pay).toHaveBeenCalledWith('o1', { payments: [{ method: 'other', amount: 11, reference: 'z-9' }] }));
  });

  describe('the shops own payment types', () => {
    const open = async () => {
      pickupApi.list.mockResolvedValue([order('o1', { paid: false })]);
      pickupApi.pay.mockResolvedValue(order('o1'));
      adminApi.settings.get.mockResolvedValue({ tenderTypes: [ZELLE, CHECK] });
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Take payment' }));
      return screen.findByTestId('pay-custom-t-zelle');
    };
    const submit = () => fireEvent.click(screen.getAllByRole('button', { name: 'Take payment' })[1]);

    it('has no separate Zelle method, only the Zelle payment type', async () => {
      await open();
      expect(screen.queryByTestId('pay-method-zelle')).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
      expect(screen.getByTestId('pay-custom-t-zelle')).toHaveTextContent('Zelle');
      expect(screen.getByText('Send to 555-0100')).toBeInTheDocument();
    });

    it('sends the type with its trimmed reference, and no cash handed over', async () => {
      fireEvent.click(await open());
      fireEvent.change(screen.getByLabelText('Confirmation # (optional)'), { target: { value: ' z-9 ' } });
      expect(screen.queryByLabelText('Cash handed over')).not.toBeInTheDocument();
      submit();
      await waitFor(() => expect(pickupApi.pay).toHaveBeenCalledWith('o1', { payments: [{ method: 'custom', tenderTypeId: 't-zelle', reference: 'z-9', amount: 11 }] }));
    });

    it('sends an optional reference left blank as none', async () => {
      fireEvent.click(await open());
      submit();
      await waitFor(() => expect(pickupApi.pay).toHaveBeenCalledWith('o1', { payments: [{ method: 'custom', tenderTypeId: 't-zelle', amount: 11 }] }));
    });

    it('holds a required reference back until it is typed', async () => {
      await open();
      fireEvent.click(screen.getByTestId('pay-custom-t-check'));
      submit();
      expect(await screen.findByText('Enter Check # for Check')).toBeInTheDocument();
      expect(pickupApi.pay).not.toHaveBeenCalled();
    });

    it('is one choice at a time: a built-in after a type is sent as that method with no type id or reference, and back again', async () => {
      await open();
      pickupApi.pay.mockRejectedValueOnce(new Error('try again'));
      fireEvent.click(screen.getByTestId('pay-custom-t-zelle'));
      fireEvent.change(screen.getByLabelText('Confirmation # (optional)'), { target: { value: 'ZL-1' } });
      fireEvent.click(screen.getByTestId('pay-method-cash'));
      expect(screen.getByTestId('pay-method-cash')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('pay-custom-t-zelle')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByLabelText('Confirmation # (optional)')).not.toBeInTheDocument();
      submit();
      await waitFor(() => expect(pickupApi.pay).toHaveBeenCalledWith('o1', { payments: [{ method: 'cash', amount: 11 }], cashTendered: 11 }));

      await screen.findByText('try again');
      pickupApi.pay.mockClear();
      fireEvent.click(screen.getByTestId('pay-custom-t-zelle'));
      expect(screen.getByLabelText('Confirmation # (optional)')).toHaveValue('');
      submit();
      await waitFor(() => expect(pickupApi.pay).toHaveBeenCalledWith('o1', { payments: [{ method: 'custom', tenderTypeId: 't-zelle', amount: 11 }] }));
    });
  });

  it('shows the server message when payment is refused', async () => {
    pickupApi.list.mockResolvedValue([order('o1', { paid: false, priceMismatch: true })]);
    pickupApi.pay.mockRejectedValue(new Error('Payments are $1.00 short'));
    renderPage();
    expect(await screen.findByText(/sender charged a different amount/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Take payment' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Take payment' })[1]);
    expect(await screen.findByText('Payments are $1.00 short')).toBeInTheDocument();
  });

  it('clears the search back to the counter list', async () => {
    pickupApi.list.mockResolvedValue([]);
    renderPage();
    await screen.findByText('No orders are waiting at the counter.');
    fireEvent.change(screen.getByLabelText('Code, name or phone'), { target: { value: 'zzz' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
    expect(await screen.findByText('No open order matches "zzz".')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(await screen.findByText('No orders are waiting at the counter.')).toBeInTheDocument();
  });

  it('hides Card when the register has no terminal', async () => {
    pickupApi.list.mockResolvedValue([order('o1', { paid: false })]);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Take payment' }));
    expect(screen.queryByTestId('pay-method-card')).not.toBeInTheDocument();
    expect(screen.getByTestId('pay-method-cash')).toBeInTheDocument();
  });

  it('charges the reader and pays with the attempt once approved', async () => {
    pickupApi.cardTerminal.mockResolvedValue({ available: true });
    pickupApi.list.mockResolvedValue([order('o1', { paid: false })]);
    pickupApi.cardCharge.mockResolvedValue({ attemptId: 'a1', chargeId: 'c1' });
    pickupApi.pay.mockResolvedValue(order('o1'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Take payment' }));
    fireEvent.click(await screen.findByTestId('pay-method-card'));
    fireEvent.click(screen.getByRole('button', { name: 'Charge card' }));

    await waitFor(() => expect(pickupApi.pay).toHaveBeenCalledWith('o1', { payments: [{ method: 'card', amount: 11 }], attemptId: 'a1' }), { timeout: 5000 });
    expect(pickupApi.cardCharge).toHaveBeenCalledWith('o1');
  });
});
