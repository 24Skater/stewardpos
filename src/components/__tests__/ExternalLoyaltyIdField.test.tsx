import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ExternalLoyaltyIdField from '../ExternalLoyaltyIdField';

const lookup = vi.fn();
const setExternalId = vi.fn();
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  loyaltyApi: { lookup: (id: string) => lookup(id), setExternalId: (id: string, v: string | null) => setExternalId(id, v) },
}));

const result = { mode: 'external', enabled: false, points: 0, lifetimePoints: 0, tier: null, redemptionRate: null, minPointsRedemption: null, externalId: 'M-1' };

beforeEach(() => {
  lookup.mockReset();
  setExternalId.mockReset();
});

describe('ExternalLoyaltyIdField', () => {
  it('shows the stored id and saves a change', async () => {
    lookup.mockResolvedValue(result);
    setExternalId.mockResolvedValue({ externalId: 'M-2' });
    render(<ExternalLoyaltyIdField customerId="c1" />);
    const input = await screen.findByLabelText('Loyalty member id');
    expect(input).toHaveValue('M-1');
    expect(screen.getByRole('button', { name: 'Save member id' })).toBeDisabled();
    fireEvent.change(input, { target: { value: ' M-2 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save member id' }));
    await waitFor(() => expect(setExternalId).toHaveBeenCalledWith('c1', 'M-2'));
    expect(await screen.findByRole('status')).toHaveTextContent('Member id saved');
  });

  it('reports a failure and clears the id when emptied', async () => {
    lookup.mockResolvedValue({ ...result, externalId: null });
    setExternalId.mockRejectedValue(new Error('nope'));
    render(<ExternalLoyaltyIdField customerId="c1" />);
    const input = await screen.findByLabelText('Loyalty member id');
    fireEvent.change(input, { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save member id' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('nope');
    setExternalId.mockResolvedValue({ externalId: null });
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.change(input, { target: { value: 'Y' } });
    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Save member id' })).toBeDisabled();
  });

  it.each([
    ['internal', { ...result, mode: 'internal' }],
    ['a failed lookup', null],
  ])('renders nothing for %s', async (_l, value) => {
    if (value) lookup.mockResolvedValue(value);
    else lookup.mockRejectedValue(new Error('403'));
    const { container } = render(<ExternalLoyaltyIdField customerId="c1" />);
    await waitFor(() => expect(lookup).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
