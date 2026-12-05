import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import type { TaxByRate } from '@/lib/api';
import { money } from './SalesReport';

interface TaxByRateReportProps {
  data: TaxByRate[] | null;
  loading: boolean;
  error: string | null;
}

/** Tax collected per rate, as the server summed it from each order's own tax lines. */
export default function TaxByRateReport({ data, loading, error }: TaxByRateReportProps) {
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

  const totalTax = data.reduce((sum, row) => sum + row.taxAmount, 0);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Tax by rate</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Rate</TableHead>
              <TableHead className="text-right">Percent</TableHead>
              <TableHead className="text-right">Orders</TableHead>
              <TableHead className="text-right">Taxable sales</TableHead>
              <TableHead className="text-right">Tax collected</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                  No tax was collected in this period
                </TableCell>
              </TableRow>
            ) : (
              <>
                {data.map((row) => (
                  <TableRow key={`${row.name}-${row.rateBps}`}>
                    <TableCell className="font-medium">{row.name}</TableCell>
                    <TableCell className="text-right">{(row.rateBps / 100).toFixed(2)}%</TableCell>
                    <TableCell className="text-right">{row.orderCount}</TableCell>
                    <TableCell className="text-right">{money(row.taxableAmount)}</TableCell>
                    <TableCell className="text-right font-semibold">{money(row.taxAmount)}</TableCell>
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell colSpan={4} className="font-medium">
                    Total
                  </TableCell>
                  <TableCell className="text-right font-bold">{money(totalTax)}</TableCell>
                </TableRow>
              </>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
