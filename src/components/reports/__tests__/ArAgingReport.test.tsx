import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ArAgingReport from '../ArAgingReport';
import type { ArAging } from '@/lib/api';

const buckets = (over: Partial<ArAging['buckets']> = {}): ArAging['buckets'] => ({
  current: 0, days1to30: 0, days31to60: 0, days61to90: 0, days90plus: 0, ...over,
});

const DATA: ArAging = {
  asOf: '2026-06-30',
  buckets: buckets({ current: 10, days31to60: 25, days90plus: 5 }),
  total: 40,
  customers: [
    { customerId: 'c1', customerName: 'Ada', buckets: buckets({ current: 10, days31to60: 25 }), total: 35 },
    { customerId: null, customerName: null, buckets: buckets({ days90plus: 5 }), total: 5 },
  ],
};

describe('ArAgingReport', () => {
  it('shows each customer across the buckets and the totals row', () => {
    render(<ArAgingReport loading={false} error={null} data={DATA} />);

    expect(screen.getByText('Receivables aging as of 2026-06-30')).toBeInTheDocument();
    expect(screen.getByText('Ada')).toBeInTheDocument();
    expect(screen.getByText('No customer')).toBeInTheDocument();
    expect(screen.getByText('Over 90 days')).toBeInTheDocument();
    expect(screen.getAllByText('$35.00')).toHaveLength(1);
    expect(screen.getByText('$40.00')).toBeInTheDocument();
  });

  it('says so when nothing is open', () => {
    render(<ArAgingReport loading={false} error={null} data={{ ...DATA, customers: [], total: 0, buckets: buckets() }} />);
    expect(screen.getByText('No open invoices')).toBeInTheDocument();
  });

  it('shows the error, the loading state, and nothing without data', () => {
    const { rerender, container } = render(<ArAgingReport loading={false} error="Boom" data={null} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');

    rerender(<ArAgingReport loading error={null} data={null} />);
    expect(screen.getByText('Loading report')).toBeInTheDocument();

    rerender(<ArAgingReport loading={false} error={null} data={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
