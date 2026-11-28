import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

/** Tax setup screen: jurisdictions, rates and classes can be created, changed and removed. */

const J = { id: 'j1', name: 'Texas' };
const R = { id: 'r1', jurisdictionId: 'j1', name: 'State', rateBps: 625, active: true };
const C = { id: 'c1', name: 'Standard', kind: 'rates', rateIds: ['r1'] };

const api = {
  jurisdictions: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  rates: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
  classes: { list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn() },
};
vi.mock('@/lib/api', () => ({ taxApi: api }));
const toast = vi.fn();
vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast, dismiss: vi.fn(), toasts: [] }),
}));
vi.mock('@/components/AdminLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const { default: AdminTax } = await import('../admin/AdminTax');

beforeEach(() => {
  vi.clearAllMocks();
  api.jurisdictions.list.mockResolvedValue([J]);
  api.rates.list.mockResolvedValue([R]);
  api.classes.list.mockResolvedValue([C]);
  api.jurisdictions.create.mockResolvedValue({ id: 'j2', name: 'Ohio' });
  api.rates.create.mockResolvedValue({});
  api.rates.update.mockResolvedValue({});
  api.rates.remove.mockResolvedValue(undefined);
  api.classes.create.mockResolvedValue({});
  api.classes.remove.mockResolvedValue(undefined);
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

function renderPage() {
  return render(
    <MemoryRouter>
      <AdminTax />
    </MemoryRouter>
  );
}

describe('AdminTax', () => {
  it('lists rates as percentages', async () => {
    renderPage();

    expect(await screen.findByText('6.25%')).toBeInTheDocument();
    expect(screen.getByText('State')).toBeInTheDocument();
  });

  it('creates a rate, converting percent to basis points', async () => {
    renderPage();
    await screen.findByText('6.25%');

    fireEvent.change(screen.getByLabelText('Rate name'), { target: { value: 'City' } });
    fireEvent.change(screen.getByLabelText('Rate (%)'), { target: { value: '2.5' } });
    fireEvent.change(screen.getByLabelText('Jurisdiction'), { target: { value: 'j1' } });
    fireEvent.click(screen.getByText('Add rate'));

    await waitFor(() =>
      expect(api.rates.create).toHaveBeenCalledWith({ jurisdictionId: 'j1', name: 'City', rateBps: 250, active: true })
    );
  });

  it('refuses a rate without a jurisdiction', async () => {
    renderPage();
    await screen.findByText('6.25%');

    fireEvent.change(screen.getByLabelText('Rate name'), { target: { value: 'City' } });
    fireEvent.change(screen.getByLabelText('Rate (%)'), { target: { value: '2' } });
    fireEvent.click(screen.getByText('Add rate'));

    expect(api.rates.create).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'destructive' }));
  });

  it('deactivates and deletes a rate', async () => {
    renderPage();
    await screen.findByText('6.25%');

    fireEvent.click(screen.getByText('Deactivate'));
    await waitFor(() => expect(api.rates.update).toHaveBeenCalledWith('r1', { active: false }));

    fireEvent.click(screen.getByLabelText('Delete rate State'));
    await waitFor(() => expect(api.rates.remove).toHaveBeenCalledWith('r1'));
  });

  it('adds a jurisdiction and a class that uses chosen rates', async () => {
    renderPage();
    await screen.findByText('6.25%');

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Jurisdictions' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Jurisdictions' }));
    fireEvent.change(await screen.findByLabelText('Jurisdiction name'), { target: { value: 'Ohio' } });
    fireEvent.click(screen.getByText('Add jurisdiction'));
    await waitFor(() => expect(api.jurisdictions.create).toHaveBeenCalledWith('Ohio'));

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Classes' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Classes' }));
    fireEvent.change(await screen.findByLabelText('Class name'), { target: { value: 'Books' } });
    fireEvent.click(screen.getByLabelText('Include State'));
    fireEvent.click(screen.getByText('Add class'));
    await waitFor(() =>
      expect(api.classes.create).toHaveBeenCalledWith({ name: 'Books', kind: 'rates', rateIds: ['r1'] })
    );

    fireEvent.click(screen.getByLabelText('Delete class Standard'));
    await waitFor(() => expect(api.classes.remove).toHaveBeenCalledWith('c1'));
  });
});
