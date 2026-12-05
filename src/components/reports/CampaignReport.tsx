import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { money } from './SalesReport';
import { ReportLoadingState } from './ReportLoadingState';
import type { CampaignFigures } from '@/lib/api';

export interface CampaignReportProps {
  data: CampaignFigures[] | null;
  loading: boolean;
  error: string | null;
  onDownload: () => void;
}

/**
 * What each campaign took in the period: sales, refunds of those sales, donations (kept out of sales) and the
 * order count. Refunds are matched on the day the return was raised and follow the original sale's campaign.
 */
export default function CampaignReport({ data, loading, error, onDownload }: CampaignReportProps) {
  if (loading) return <ReportLoadingState />;

  if (error) {
    return (
      <Card role="alert">
        <CardHeader>
          <CardTitle>The campaign report could not be loaded</CardTitle>
        </CardHeader>
        <CardContent className="text-muted-foreground">{error}</CardContent>
      </Card>
    );
  }

  const rows = data ?? [];

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>Campaigns</CardTitle>
        <Button variant="outline" size="sm" onClick={onDownload}>
          <Download className="mr-2 h-4 w-4" aria-hidden="true" />
          Download CSV
        </Button>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="py-8 text-center text-muted-foreground">No campaigns yet</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Campaign</TableHead>
                <TableHead scope="col" className="text-right">Orders</TableHead>
                <TableHead scope="col" className="text-right">Gross sales</TableHead>
                <TableHead scope="col" className="text-right">Refunds</TableHead>
                <TableHead scope="col" className="text-right">Net sales</TableHead>
                <TableHead scope="col" className="text-right">Donations</TableHead>
                <TableHead scope="col" className="text-right">Raised</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.campaign.id}>
                  <TableCell className="font-medium">{row.campaign.name}</TableCell>
                  <TableCell className="text-right">{row.orderCount}</TableCell>
                  <TableCell className="text-right">{money(row.gross)}</TableCell>
                  <TableCell className="text-right">{money(row.refunds)}</TableCell>
                  <TableCell className="text-right">{money(row.netAfterRefunds)}</TableCell>
                  <TableCell className="text-right">{money(row.donations)}</TableCell>
                  <TableCell className="text-right font-semibold">{money(row.raised)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
