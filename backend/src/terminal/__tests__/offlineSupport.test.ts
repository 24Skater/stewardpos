import { describe, expect, it } from 'vitest';
import { ManualTerminalAdapter } from '../ManualTerminalAdapter';
import { StripeTerminalAdapter } from '../StripeTerminalAdapter';
import { supportsOfflineCard, type TerminalPort } from '../TerminalPort';

describe('offline card support', () => {
  it('is refused for the manual adapter', () => {
    expect(supportsOfflineCard(new ManualTerminalAdapter())).toBe(false);
  });

  it('is refused for the Stripe adapter', () => {
    const stripe = new StripeTerminalAdapter({ secretKey: 'sk_test_x', locationId: 'loc', readerId: 'rdr' } as never);
    expect(supportsOfflineCard(stripe)).toBe(false);
  });

  it('is refused when an adapter says nothing, and allowed only on an explicit true', () => {
    expect(supportsOfflineCard({} as TerminalPort)).toBe(false);
    expect(supportsOfflineCard({ supportsOffline: true } as TerminalPort)).toBe(true);
  });
});
