import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import MarginReport from '../MarginReport';
import type { MarginReport as MarginData } from '@/lib/api';

const DATA: MarginData = {
  products: [
    { productId: 'p1', name: 'Beans', quantity: 4, revenue: 20, hasCost: true, costedRevenue: 20, cost: 12, margin: 8, marginPercent: 40 },
    { productId: 'p2', name: 'Mystery', quantity: 1, revenue: 99.99, hasCost: false, costedRevenue: null, cost: null, margin: null, marginPercent: null },
    { productId: 'p3', name: 'Freebie', quantity: 1, revenue: 0, hasCost: true, costedRevenue: 0, cost: 1, margin: -1, marginPercent: null },
  ],
  totals: { costedRevenue: 20, cost: 13, margin: 7, marginPercent: 35, productsWithoutCost: 1 },
};

describe('MarginReport', () => {
  it('shows margin for costed products and "no cost" instead of a margin for the rest', () => {
    render(<MarginReport loading={false} error={null} data={DATA} />);
    expect(screen.getByText('40.0%')).toBeInTheDocument();
    expect(screen.getByText('no cost')).toBeInTheDocument();
    expect(screen.getByText('$99.99')).toBeInTheDocument();
    expect(screen.getByText('n/a')).toBeInTheDocument();
    expect(screen.getByText('Total (1 without cost excluded)')).toBeInTheDocument();
    expect(screen.getByText('35.0%')).toBeInTheDocument();
  });

  it('drops the exclusion note when every product has a cost, and says so when empty', () => {
    const { rerender } = render(
      <MarginReport loading={false} error={null} data={{ ...DATA, totals: { ...DATA.totals, productsWithoutCost: 0 } }} />
    );
    expect(screen.getByText('Total')).toBeInTheDocument();
    rerender(<MarginReport loading={false} error={null} data={{ products: [], totals: { ...DATA.totals, marginPercent: null } }} />);
    expect(screen.getByText('No sales in this period')).toBeInTheDocument();
  });

  it('shows the error, the loading state, and nothing without data', () => {
    const { rerender, container } = render(<MarginReport loading={false} error="Boom" data={null} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
    rerender(<MarginReport loading error={null} data={null} />);
    expect(screen.getByText('Loading report')).toBeInTheDocument();
    rerender(<MarginReport loading={false} error={null} data={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
