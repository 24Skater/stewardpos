import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import TaxByRateReport from '../TaxByRateReport';

describe('TaxByRateReport', () => {
  it('lists each rate and totals the tax collected', () => {
    render(
      <TaxByRateReport
        loading={false}
        error={null}
        data={[
          { name: 'City', rateBps: 250, orderCount: 1, taxableAmount: 10, taxAmount: 0.25 },
          { name: 'State', rateBps: 600, orderCount: 2, taxableAmount: 20, taxAmount: 1.2 },
        ]}
      />
    );

    expect(screen.getByText('State')).toBeInTheDocument();
    expect(screen.getByText('6.00%')).toBeInTheDocument();
    expect(screen.getByText('$1.20')).toBeInTheDocument();
    expect(screen.getByText('$1.45')).toBeInTheDocument();
  });

  it('says so when nothing was collected', () => {
    render(<TaxByRateReport loading={false} error={null} data={[]} />);
    expect(screen.getByText('No tax was collected in this period')).toBeInTheDocument();
  });

  it('shows the error and the loading state', () => {
    const { rerender } = render(<TaxByRateReport loading={false} error="Boom" data={null} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');

    rerender(<TaxByRateReport loading error={null} data={null} />);
    expect(screen.getByText('Loading report')).toBeInTheDocument();
  });
});
