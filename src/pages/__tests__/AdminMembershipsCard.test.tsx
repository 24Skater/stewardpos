import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

const membershipsApi = {
  listPlans: vi.fn(), listSubscriptions: vi.fn(), beginCardSetup: vi.fn(), saveCard: vi.fn(), removeCard: vi.fn(),
};
const adminApi = { settings: { get: vi.fn() } };
vi.mock('@/lib/api', () => ({ membershipsApi, adminApi, customersApi: { list: vi.fn() }, productsApi: { list: vi.fn() }, invoicesApi: {} }));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const loadStripe = vi.fn();
const confirmSetup = vi.fn();
vi.mock('@stripe/stripe-js', () => ({ loadStripe }));
vi.mock('@stripe/react-stripe-js', () => ({
  Elements: ({ children }: { children: ReactNode }) => <>{children}</>,
  PaymentElement: () => <div data-testid="payment-element" />,
  useStripe: () => ({ confirmSetup }),
  useElements: () => ({}),
}));

const { default: AdminMemberships } = await import('../admin/AdminMemberships');

const sub = (over: Record<string, unknown> = {}) => ({
  id: 's1', customerId: 'c1', customerName: 'Ada', planId: 'p1', planName: 'Family', price: 50, interval: 'month',
  status: 'active', currentPeriodStart: '2026-03-01', nextRenewalAt: '2026-04-01', paymentMode: 'manual',
  cardOnFile: false, latestInvoiceId: null, latestInvoicePaid: false, ...over,
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminMemberships />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  Object.values(membershipsApi).forEach((fn) => fn.mockReset());
  loadStripe.mockReset();
  confirmSetup.mockReset();
  adminApi.settings.get.mockReset();
  adminApi.settings.get.mockResolvedValue({ config: { stripePublishableKey: 'pk_test_123' } });
  loadStripe.mockResolvedValue({});
  membershipsApi.listPlans.mockResolvedValue([]);
  membershipsApi.listSubscriptions.mockResolvedValue([sub()]);
  membershipsApi.beginCardSetup.mockResolvedValue({ clientSecret: 'seti_1_secret_x' });
});

async function openAddCard() {
  fireEvent.click(await screen.findByRole('button', { name: 'Add card for Ada' }));
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByTestId('payment-element');
  return dialog;
}

describe('membership card on file', () => {
  it('sets up, confirms with Stripe and posts the SetupIntent id', async () => {
    membershipsApi.saveCard.mockResolvedValue(sub({ cardOnFile: true }));
    renderPage();
    const dialog = await openAddCard();
    expect(membershipsApi.beginCardSetup).toHaveBeenCalledWith('s1');
    expect(loadStripe).toHaveBeenCalledWith('pk_test_123');
    confirmSetup.mockResolvedValue({ setupIntent: { id: 'seti_abc', status: 'succeeded' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save card' }));
    await waitFor(() => expect(membershipsApi.saveCard).toHaveBeenCalledWith('s1', 'seti_abc'));
    expect(confirmSetup).toHaveBeenCalledWith(expect.objectContaining({ redirect: 'if_required' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows a Stripe error inline and saves nothing', async () => {
    renderPage();
    const dialog = await openAddCard();
    confirmSetup.mockResolvedValue({ error: { message: 'Your card was declined.' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save card' }));
    expect(await within(dialog).findByText('Your card was declined.')).toBeInTheDocument();
    expect(membershipsApi.saveCard).not.toHaveBeenCalled();
  });

  it('shows the server error when keeping the card fails', async () => {
    membershipsApi.saveCard.mockRejectedValue(new Error('Setup was not completed'));
    renderPage();
    const dialog = await openAddCard();
    confirmSetup.mockResolvedValue({ setupIntent: { id: 'seti_abc', status: 'succeeded' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save card' }));
    expect(await within(dialog).findByText('Setup was not completed')).toBeInTheDocument();
  });

  it('says so when the setup call fails', async () => {
    membershipsApi.beginCardSetup.mockRejectedValue(new Error('Stripe is not configured'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add card for Ada' }));
    expect(await screen.findByText('Stripe is not configured')).toBeInTheDocument();
  });

  it('removes a card after confirming', async () => {
    membershipsApi.listSubscriptions.mockResolvedValue([sub({ cardOnFile: true, paymentMode: 'card' })]);
    membershipsApi.removeCard.mockResolvedValue(sub());
    renderPage();
    expect(await screen.findByText('Card on file')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove card for Ada' }));
    expect(membershipsApi.removeCard).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm remove card' }));
    await waitFor(() => expect(membershipsApi.removeCard).toHaveBeenCalledWith('s1'));
  });

  it('shows a removal failure on the row', async () => {
    membershipsApi.listSubscriptions.mockResolvedValue([sub({ cardOnFile: true })]);
    membershipsApi.removeCard.mockRejectedValue(new Error('Could not remove'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove card for Ada' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm remove card' }));
    expect(await screen.findByText('Could not remove')).toBeInTheDocument();
  });

  it.each([
    ['no publishable key', {}],
    ['a secret key pasted into the field', { config: { stripePublishableKey: 'sk_live_nope' } }],
  ])('offers no card form with %s', async (_name, settings) => {
    adminApi.settings.get.mockResolvedValue(settings);
    renderPage();
    await screen.findByText('Ada');
    await waitFor(() => expect(adminApi.settings.get).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Add card for Ada' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(loadStripe).not.toHaveBeenCalled();
  });
});
