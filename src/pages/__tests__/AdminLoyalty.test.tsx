import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';

const program = vi.fn();
const saveProgram = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loyaltyApi: { program: () => program(), saveProgram: (b: unknown) => saveProgram(b) },
}));
vi.mock('@/components/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));

const { default: AdminLoyalty } = await import('../admin/AdminLoyalty');

const saved = {
  id: 'p1',
  name: 'Rewards',
  description: null,
  pointsPerDollar: 2,
  pointsRedemptionRate: 100,
  minPointsRedemption: 100,
  tiers: [{ name: 'Gold', minPoints: 1000, multiplier: 2 }],
  isActive: true,
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AdminLoyalty />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('AdminLoyalty', () => {
  it('loads the program and saves edits, including tiers', async () => {
    program.mockResolvedValue({ mode: 'internal', program: saved });
    saveProgram.mockResolvedValue(saved);
    renderPage();
    // The form renders with defaults before the program arrives, so wait for the loaded value.
    await waitFor(() => expect(screen.getByLabelText('Points earned per $1')).toHaveValue('2'));
    expect(screen.getByLabelText('Tier name')).toHaveValue('Gold');

    fireEvent.change(screen.getByLabelText('Points earned per $1'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add tier' }));
    fireEvent.change(screen.getAllByLabelText('Tier name')[1], { target: { value: 'Plat' } });
    fireEvent.change(screen.getAllByLabelText('Lifetime points')[1], { target: { value: '5000' } });
    fireEvent.change(screen.getAllByLabelText('Multiplier')[1], { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove tier 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save program' }));

    await waitFor(() => expect(saveProgram).toHaveBeenCalled());
    expect(saveProgram.mock.calls[0][0]).toEqual({
      name: 'Rewards',
      description: null,
      pointsPerDollar: 3,
      pointsRedemptionRate: 100,
      minPointsRedemption: 100,
      tiers: [{ name: 'Plat', minPoints: 5000, multiplier: 3 }],
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Program saved');
  });

  it('starts from defaults when no program exists and shows a save failure', async () => {
    program.mockResolvedValue({ mode: 'internal', program: null });
    saveProgram.mockRejectedValue(new Error('Minimum is too high'));
    renderPage();
    expect(await screen.findByLabelText('Program name')).toHaveValue('Rewards');
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Points' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save program' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Minimum is too high');
    expect(saveProgram.mock.calls[0][0]).toMatchObject({ description: 'Points' });
  });

  it.each([
    ['off', 'Loyalty is off'],
    ['external', 'External loyalty'],
  ])('shows no form in %s mode', async (mode, heading) => {
    program.mockResolvedValue({ mode, program: null });
    renderPage();
    expect(await screen.findByText(heading)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save program' })).not.toBeInTheDocument();
  });

  it('reports a load failure', async () => {
    program.mockRejectedValue(new Error('down'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('down');
  });
});
