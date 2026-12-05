import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import CampaignReport from '../CampaignReport';
import type { CampaignFigures } from '@/lib/api';

const row = (name: string, over: Partial<CampaignFigures> = {}): CampaignFigures => ({
  campaign: { id: name, name, startsOn: null, endsOn: null, goalCents: null, active: true, externalSource: null, externalId: null },
  orderCount: 3, gross: 120, net: 110, donations: 40, refunds: 15, netAfterRefunds: 95, raised: 135, goalPercent: null, ...over,
});

describe('CampaignReport', () => {
  it('shows each campaign\'s orders, sales, refunds, donations and what it raised', () => {
    render(<CampaignReport data={[row('Bake Sale')]} loading={false} error={null} onDownload={vi.fn()} />);

    const cells = screen.getAllByRole('cell').map((c) => c.textContent);
    expect(cells).toEqual(['Bake Sale', '3', '$120.00', '$15.00', '$95.00', '$40.00', '$135.00']);
  });

  it('downloads the CSV', () => {
    const onDownload = vi.fn();
    render(<CampaignReport data={[row('A')]} loading={false} error={null} onDownload={onDownload} />);

    fireEvent.click(screen.getByRole('button', { name: /download csv/i }));

    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it('says so when there are no campaigns, while loading and when it fails', () => {
    const { rerender } = render(<CampaignReport data={[]} loading={false} error={null} onDownload={vi.fn()} />);
    expect(screen.getByText('No campaigns yet')).toBeInTheDocument();

    rerender(<CampaignReport data={null} loading error={null} onDownload={vi.fn()} />);
    expect(screen.getByText('Loading report')).toBeInTheDocument();

    rerender(<CampaignReport data={null} loading={false} error="Boom" onDownload={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Boom');
  });

  it('treats missing data as an empty list', () => {
    render(<CampaignReport data={null} loading={false} error={null} onDownload={vi.fn()} />);
    expect(screen.getByText('No campaigns yet')).toBeInTheDocument();
  });
});
