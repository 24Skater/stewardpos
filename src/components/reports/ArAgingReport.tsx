import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import type { ArAging, ArAgingBuckets } from '@/lib/api';
import { money } from './SalesReport';

interface ArAgingReportProps {
  data: ArAging | null;
  loading: boolean;
  error: string | null;
}

const COLUMNS: Array<[keyof ArAgingBuckets, string]> = [
  ['current', 'Current'],
  ['days1to30', '1-30 days'],
  ['days31to60', '31-60 days'],
  ['days61to90', '61-90 days'],
  ['days90plus', 'Over 90 days'],
];

/** Open invoices by how long past their due date they are, in total and per customer. */
export default function ArAgingReport({ data, loading, error }: ArAgingReportProps) {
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

  return (
    <Card>
      <CardHeader>
        <CardTitle>Receivables aging as of {data.asOf}</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Customer</TableHead>
              {COLUMNS.map(([key, label]) => (
                <TableHead key={key} className="text-right">
                  {label}
                </TableHead>
              ))}
              <TableHead className="text-right">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.customers.length === 0 ? (
              <TableRow>
                <TableCell colSpan={COLUMNS.length + 2} className="py-8 text-center text-muted-foreground">
                  No open invoices
                </TableCell>
              </TableRow>
            ) : (
              <>
                {data.customers.map((row) => (
                  <TableRow key={row.customerId ?? 'none'}>
                    <TableCell className="font-medium">{row.customerName ?? 'No customer'}</TableCell>
                    {COLUMNS.map(([key]) => (
                      <TableCell key={key} className="text-right tabular-nums">
                        {money(row.buckets[key])}
                      </TableCell>
                    ))}
                    <TableCell className="text-right font-semibold tabular-nums">{money(row.total)}</TableCell>
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell className="font-medium">Total</TableCell>
                  {COLUMNS.map(([key]) => (
                    <TableCell key={key} className="text-right font-bold tabular-nums">
                      {money(data.buckets[key])}
                    </TableCell>
                  ))}
                  <TableCell className="text-right font-bold tabular-nums">{money(data.total)}</TableCell>
                </TableRow>
              </>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
