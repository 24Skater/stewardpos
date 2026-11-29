import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import LoyaltyRedeem from '../LoyaltyRedeem';
import type { LoyaltyLookup } from '@/lib/api';

const internal: LoyaltyLookup = {
  mode: 'internal',
  enabled: true,
  points: 500,
  lifetimePoints: 900,
  tier: 'Gold',
  redemptionRate: 100,
  minPointsRedemption: 100,
  externalId: null,
};

const base = { redeemPoints: null, discountCents: null, error: null, onRedeem: vi.fn() };

describe('LoyaltyRedeem', () => {
  it.each<[string, LoyaltyLookup | undefined]>([
    ['external', { ...internal, mode: 'external', enabled: false }],
    ['off', { ...internal, mode: 'off', enabled: false }],
    ['no program', { ...internal, enabled: false }],
    ['not loaded', undefined],
  ])('is hidden when loyalty is %s', (_label, lookup) => {
    const { container } = render(<LoyaltyRedeem {...base} lookup={lookup} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows points and tier and redeems a valid amount', () => {
    const onRedeem = vi.fn();
    render(<LoyaltyRedeem {...base} lookup={internal} onRedeem={onRedeem} />);
    expect(screen.getByText('500 points (Gold)')).toBeInTheDocument();
    const redeem = screen.getByRole('button', { name: 'Redeem' });
    expect(redeem).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/points to redeem/i), { target: { value: '50' } });
    expect(redeem).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/points to redeem/i), { target: { value: '600' } });
    expect(redeem).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/points to redeem/i), { target: { value: '200' } });
    fireEvent.click(redeem);
    expect(onRedeem).toHaveBeenCalledWith(200);
  });

  it('shows the server figure for applied points and can remove them', () => {
    const onRedeem = vi.fn();
    render(<LoyaltyRedeem {...base} lookup={internal} redeemPoints={200} discountCents={200} onRedeem={onRedeem} />);
    expect(screen.getByText('Redeeming 200 points: -$2.00')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(onRedeem).toHaveBeenCalledWith(null);
  });

  it('omits the figure until the quote answers and shows a refusal', () => {
    render(<LoyaltyRedeem {...base} lookup={{ ...internal, tier: 'standard' }} redeemPoints={200} error="Not enough loyalty points" />);
    expect(screen.getByText('Redeeming 200 points')).toBeInTheDocument();
    expect(screen.getByText('500 points')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Not enough loyalty points');
  });

  it('disables entry when the balance is under the minimum', () => {
    render(<LoyaltyRedeem {...base} lookup={{ ...internal, points: 20 }} />);
    expect(screen.getByLabelText(/points to redeem/i)).toBeDisabled();
  });
});
