import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

const membershipsApi = {
  listPlans: vi.fn(), createPlan: vi.fn(), updatePlan: vi.fn(), listSubscriptions: vi.fn(), enrol: vi.fn(), act: vi.fn(), pay: vi.fn(),
};
const customersApi = { list: vi.fn() };
const productsApi = { list: vi.fn() };
const adminApi = { settings: { get: vi.fn().mockResolvedValue({}) } };
vi.mock('@/lib/api', () => ({ membershipsApi, customersApi, productsApi, adminApi, invoicesApi: {} }));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminMemberships } = await import('../admin/AdminMemberships');

const PLAN = { id: 'p1', name: 'Family', price: 50, interval: 'month', benefits: {}, active: true };
const sub = (over: Record<string, unknown> = {}) => ({
  id: 's1', customerId: 'c1', customerName: 'Ada', planId: 'p1', planName: 'Family', price: 50, interval: 'month',
  status: 'active', currentPeriodStart: '2026-03-01', nextRenewalAt: '2026-04-01', paymentMode: 'manual',
  latestInvoiceId: 'i1', latestInvoicePaid: false, ...over,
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
  [...Object.values(membershipsApi), customersApi.list].forEach((fn) => fn.mockReset());
  membershipsApi.listPlans.mockResolvedValue([PLAN]);
  membershipsApi.listSubscriptions.mockResolvedValue([sub()]);
  customersApi.list.mockResolvedValue([{ id: 'c1', name: 'Ada' }]);
  productsApi.list.mockReset();
  productsApi.list.mockResolvedValue([{ id: 'prod-1', name: 'Tea' }]);
});

describe('AdminMemberships', () => {
  it('lists plans and members', async () => {
    renderPage();
    expect(await screen.findByText('every month')).toBeInTheDocument();
    expect(await screen.findByText('Family ($50.00)')).toBeInTheDocument();
    expect(screen.getByText('2026-04-01')).toBeInTheDocument();
  });

  it('says so when there are none, and when loading fails', async () => {
    membershipsApi.listPlans.mockResolvedValue([]);
    membershipsApi.listSubscriptions.mockResolvedValue([]);
    const { unmount } = renderPage();
    expect(await screen.findByText('No plans yet')).toBeInTheDocument();
    expect(await screen.findByText('No members yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enrol member' })).toBeDisabled();
    unmount();
    membershipsApi.listPlans.mockRejectedValue(new Error('Plans down'));
    membershipsApi.listSubscriptions.mockRejectedValue(new Error('Members down'));
    renderPage();
    expect(await screen.findByText('Plans down')).toBeInTheDocument();
    expect(await screen.findByText('Members down')).toBeInTheDocument();
  });

  it('creates a plan, sending the price as whole cents', async () => {
    membershipsApi.createPlan.mockResolvedValue(PLAN);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add plan' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: ' Solo ' } });
    fireEvent.change(within(dialog).getByLabelText('Price'), { target: { value: '12.34' } });
    fireEvent.change(within(dialog).getByLabelText('Billed every'), { target: { value: 'year' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save plan' }));
    await waitFor(() => expect(membershipsApi.createPlan).toHaveBeenCalledWith({ name: 'Solo', priceCents: 1234, interval: 'year', active: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('edits a plan and can close it to new members', async () => {
    membershipsApi.updatePlan.mockResolvedValue(PLAN);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Family' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByLabelText('Open to new members'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save plan' }));
    await waitFor(() => expect(membershipsApi.updatePlan).toHaveBeenCalledWith('p1', { name: 'Family', priceCents: 5000, interval: 'month', active: false }));
  });

  it('saves member benefits in basis points and cents', async () => {
    membershipsApi.createPlan.mockResolvedValue(PLAN);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add plan' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'Gold' } });
    fireEvent.change(within(dialog).getByLabelText('Price'), { target: { value: '20' } });
    fireEvent.change(within(dialog).getByLabelText('Member discount (%)'), { target: { value: '7.5' } });
    fireEvent.change(within(dialog).getByLabelText('Prepaid credit per period'), { target: { value: '5.25' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add free item' }));
    fireEvent.change(await within(dialog).findByLabelText('Free item'), { target: { value: 'prod-1' } });
    fireEvent.change(within(dialog).getByLabelText('Per period'), { target: { value: '2' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save plan' }));
    await waitFor(() =>
      expect(membershipsApi.createPlan).toHaveBeenCalledWith({
        name: 'Gold', priceCents: 2000, interval: 'month', active: true,
        benefits: { discountBps: 750, prepaidCreditCents: 525, freeItems: [{ productId: 'prod-1', perPeriod: 2 }] },
      })
    );
  });

  it('shows saved benefits, can remove a free item, and refuses bad benefit values', async () => {
    const withBenefits = { ...PLAN, benefits: { discountBps: 1000, freeItems: [{ productId: 'prod-1', perPeriod: 3 }] } };
    membershipsApi.listPlans.mockResolvedValue([withBenefits]);
    membershipsApi.updatePlan.mockResolvedValue(withBenefits);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Family' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Member discount (%)')).toHaveValue('10');
    expect(within(dialog).getByLabelText('Per period')).toHaveValue('3');

    fireEvent.change(within(dialog).getByLabelText('Member discount (%)'), { target: { value: '150' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save plan' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('between 0.01 and 100');
    fireEvent.change(within(dialog).getByLabelText('Member discount (%)'), { target: { value: '' } });
    fireEvent.change(within(dialog).getByLabelText('Prepaid credit per period'), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save plan' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('prepaid credit must be greater than zero');
    fireEvent.change(within(dialog).getByLabelText('Prepaid credit per period'), { target: { value: '' } });
    fireEvent.change(within(dialog).getByLabelText('Per period'), { target: { value: 'x' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save plan' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Each free item needs');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save plan' }));
    // Clearing every benefit of a plan that had some sends an empty set, so the server drops them.
    await waitFor(() => expect(membershipsApi.updatePlan).toHaveBeenCalledWith('p1', { name: 'Family', priceCents: 5000, interval: 'month', active: true, benefits: {} }));
  });

  it('refuses a zero price and shows a server refusal', async () => {
    membershipsApi.createPlan.mockRejectedValue(new Error('Name taken'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Add plan' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Name'), { target: { value: 'X' } });
    fireEvent.change(within(dialog).getByLabelText('Price'), { target: { value: '0' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save plan' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter a price greater than zero');
    expect(membershipsApi.createPlan).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByLabelText('Price'), { target: { value: '5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save plan' }));
    expect(await within(dialog).findByText('Name taken')).toBeInTheDocument();
  });

  it('enrols a customer on an open plan', async () => {
    membershipsApi.enrol.mockResolvedValue(sub());
    renderPage();
    await screen.findByText('every month');
    fireEvent.click(await screen.findByRole('button', { name: 'Enrol member' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Ada' });
    fireEvent.change(within(dialog).getByLabelText('Customer'), { target: { value: 'c1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enrol member' }));
    await waitFor(() => expect(membershipsApi.enrol).toHaveBeenCalledWith({ customerId: 'c1', planId: 'p1' }));
  });

  it('shows why an enrolment failed', async () => {
    membershipsApi.enrol.mockRejectedValue(new Error('Plan closed'));
    renderPage();
    await screen.findByText('every month');
    fireEvent.click(await screen.findByRole('button', { name: 'Enrol member' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('option', { name: 'Ada' });
    fireEvent.change(within(dialog).getByLabelText('Customer'), { target: { value: 'c1' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Enrol member' }));
    expect(await within(dialog).findByText('Plan closed')).toBeInTheDocument();
  });

  it.each([
    ['active', 'Pause Ada', 'pause'],
    ['paused', 'Resume Ada', 'resume'],
    ['past_due', 'Cancel Ada', 'cancel'],
  ])('a %s member: %s', async (status, button, action) => {
    membershipsApi.listSubscriptions.mockResolvedValue([sub({ status })]);
    membershipsApi.act.mockResolvedValue(sub());
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: button }));
    await waitFor(() => expect(membershipsApi.act).toHaveBeenCalledWith('s1', action));
  });

  it('shows a refused action', async () => {
    membershipsApi.act.mockRejectedValue(new Error('Already cancelled'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel Ada' }));
    expect(await screen.findByText('Already cancelled')).toBeInTheDocument();
  });

  it('records a payment on the open renewal invoice, and offers none when paid or cancelled', async () => {
    membershipsApi.pay.mockResolvedValue(sub({ latestInvoicePaid: true }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Record payment for Ada' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByTestId('pay-method-other'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
    await waitFor(() => expect(membershipsApi.pay).toHaveBeenCalledWith('s1', { method: 'other' }));
  });

  describe('a payment in one of the shops own types', () => {
    const ZELLE = { id: 't-zelle', name: 'Zelle', enabled: true, sortOrder: 0, referenceMode: 'optional', referenceLabel: 'Confirmation #', cashierNote: 'Send to 555-0100' };
    const CHECK = { id: 't-check', name: 'Check', enabled: true, sortOrder: 1, referenceMode: 'required', referenceLabel: 'Check #', cashierNote: null };
    const openDialog = async () => {
      adminApi.settings.get.mockResolvedValue({ tenderTypes: [ZELLE, CHECK] });
      membershipsApi.pay.mockResolvedValue(sub({ latestInvoicePaid: true }));
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Record payment for Ada' }));
      const dialog = await screen.findByRole('dialog');
      await within(dialog).findByTestId('pay-custom-t-zelle');
      return dialog;
    };

    it('offers the types as buttons, and sends the chosen one with its reference', async () => {
      const dialog = await openDialog();
      expect(within(dialog).queryByTestId('pay-method-zelle')).not.toBeInTheDocument();
      expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument();
      expect(within(dialog).getByText('Send to 555-0100')).toBeInTheDocument();
      fireEvent.click(within(dialog).getByTestId('pay-custom-t-zelle'));
      fireEvent.change(within(dialog).getByLabelText('Confirmation # (optional)'), { target: { value: 'ZL-1' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      await waitFor(() => expect(membershipsApi.pay).toHaveBeenCalledWith('s1', { method: 'custom', tenderTypeId: 't-zelle', reference: 'ZL-1' }));
    });

    it('is one choice at a time, in both directions', async () => {
      const dialog = await openDialog();
      fireEvent.click(within(dialog).getByTestId('pay-custom-t-zelle'));
      fireEvent.click(within(dialog).getByTestId('pay-method-card'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      await waitFor(() => expect(membershipsApi.pay).toHaveBeenLastCalledWith('s1', { method: 'card' }));
    });

    it('holds back a required reference until it is typed', async () => {
      const dialog = await openDialog();
      fireEvent.click(within(dialog).getByTestId('pay-custom-t-check'));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Enter Check # for Check');
      expect(membershipsApi.pay).not.toHaveBeenCalled();
      fireEvent.change(within(dialog).getByLabelText('Check #'), { target: { value: '1042' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
      await waitFor(() => expect(membershipsApi.pay).toHaveBeenCalledWith('s1', { method: 'custom', tenderTypeId: 't-check', reference: '1042' }));
    });
  });

  it('shows why a payment failed and hides payment for paid and cancelled members', async () => {
    membershipsApi.pay.mockRejectedValue(new Error('Already paid'));
    const { unmount } = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Record payment for Ada' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Record payment' }));
    expect(await within(dialog).findByText('Already paid')).toBeInTheDocument();
    unmount();

    membershipsApi.listSubscriptions.mockResolvedValue([sub({ latestInvoicePaid: true }), sub({ id: 's2', customerName: 'Bo', status: 'cancelled' })]);
    renderPage();
    await screen.findByText('Bo');
    expect(screen.queryByRole('button', { name: /Record payment for/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel Bo' })).not.toBeInTheDocument();
  });
});
