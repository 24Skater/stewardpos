import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Receipt from '../Receipt';
import type { Order, Settings } from '@/lib/api';

const SETTINGS = { storeName: 'Shop', storeEmail: '', storePhone: '', taxRateDefault: 0 } as Settings;

function order(over: Partial<Order>): Order {
  return {
    id: 'o1',
    createdAt: Date.UTC(2026, 7, 19, 10, 0, 0),
    subtotal: 10,
    discountTotal: 0,
    taxTotal: 0.85,
    total: 10.85,
    paymentMethod: 'cash',
    ...over,
  } as Order;
}

describe('Receipt tax lines', () => {
  it('prints one line per rate charged', () => {
    render(
      <Receipt
        order={order({
          taxLines: [
            { name: 'State', rateBps: 600, taxableAmount: 10, taxAmount: 0.6 },
            { name: 'City', rateBps: 250, taxableAmount: 10, taxAmount: 0.25 },
          ],
        })}
        orderItems={[]}
        settings={SETTINGS}
      />
    );

    expect(screen.getByText('State (6.00%):')).toBeInTheDocument();
    expect(screen.getByText('$0.60')).toBeInTheDocument();
    expect(screen.getByText('City (2.50%):')).toBeInTheDocument();
    expect(screen.getByText('$0.25')).toBeInTheDocument();
  });

  it('keeps a single Tax line for an order without a breakdown', () => {
    render(<Receipt order={order({})} orderItems={[]} settings={SETTINGS} />);

    expect(screen.getByText('Tax:')).toBeInTheDocument();
    expect(screen.getByText('$0.85')).toBeInTheDocument();
  });

  it('names the certificate on an exempt sale', () => {
    render(
      <Receipt
        order={order({ taxTotal: 0, total: 10, taxLines: [], taxExemptCertificate: 'EX-1' })}
        orderItems={[]}
        settings={SETTINGS}
      />
    );

    expect(screen.getByText('Tax exempt, certificate EX-1')).toBeInTheDocument();
  });
});
