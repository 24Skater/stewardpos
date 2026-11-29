import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import type { GiftCardLiability } from '@/lib/api';
import { money } from './SalesReport';

interface GiftCardLiabilityReportProps {
  data: GiftCardLiability | null;
  loading: boolean;
  error: string | null;
}

/** What is owed on cards not yet spent (as of the range end), and how it moved in the range. */
export default function GiftCardLiabilityReport({ data, loading, error }: GiftCardLiabilityReportProps) {
  if (loading) {
    return (
      <div aria-busy="true" aria-live="polite">
        <span className="sr-only">Loading report</span>
        <Skeleton className="h-48 w-full" />
      </div>
    );
  }

  if (error) {
    return (
      <Card role="alert">
        <CardHeader>
          <CardTitle>The report could not be loaded</CardTitle>
        </CardHeader>
        <CardContent className="text-muted-foreground">{error}</CardContent>
      </Card>
    );
  }

  if (!data) return null;

  const rows: Array<[string, number]> = [
    ['Issued', data.issued],
    ['Reloaded', data.reloaded],
    ['Redeemed', data.redeemed],
    ['Voided', data.voided],
    ['Expired', data.expired],
    ['Adjusted (refunds to cards)', data.adjusted],
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Gift card liability</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <p className="text-sm text-muted-foreground">Outstanding at the end of the period</p>
          <p className="text-3xl font-bold tabular-nums" data-testid="gift-card-outstanding">
            {money(data.outstanding)}
          </p>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>In this period</TableHead>
              <TableHead className="text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map(([label, amount]) => (
              <TableRow key={label}>
                <TableCell>{label}</TableCell>
                <TableCell className="text-right tabular-nums">{money(amount)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
