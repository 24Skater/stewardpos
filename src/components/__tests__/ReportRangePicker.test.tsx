import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ReportRangePicker from '../ReportRangePicker';

describe('ReportRangePicker', () => {
  it('sends the presets as store days in the given zone', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-08-17T05:00:00.000Z')); // 22:00 on the 16th in Los Angeles
    const onChange = vi.fn();
    render(<ReportRangePicker period="custom" range={{}} onChange={onChange} timeZone="America/Los_Angeles" />);

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    fireEvent.click(screen.getByRole('button', { name: 'Last 30 Days' }));

    expect(onChange).toHaveBeenNthCalledWith(1, 'today', { from: '2026-08-16', to: '2026-08-16' });
    expect(onChange).toHaveBeenNthCalledWith(2, '30days', { from: '2026-07-18', to: '2026-08-16' });
    vi.useRealTimers();
  });

  it('keeps a hand-picked range within 366 days by moving the other end', () => {
    const onChange = vi.fn();
    render(<ReportRangePicker period="custom" range={{ from: '2026-01-01', to: '2026-01-31' }} onChange={onChange} />);

    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2028-01-31' } });

    expect(onChange).toHaveBeenCalledWith('custom', { from: '2027-01-31', to: '2028-01-31' });
  });

  it('presets are within the limit', () => {
    const onChange = vi.fn();
    render(<ReportRangePicker period="today" range={{}} onChange={onChange} />);

    fireEvent.click(screen.getByRole('button', { name: 'Last 30 Days' }));

    const range = onChange.mock.calls[0][1] as { from: string; to: string };
    expect((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000 + 1).toBeLessThanOrEqual(366);
  });
});
