import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import type { MarginReport as MarginData } from '@/lib/api';
import { money } from './SalesReport';

interface MarginReportProps {
  data: MarginData | null;
  loading: boolean;
  error: string | null;
}

const percent = (p: number | null) => (p === null ? 'n/a' : `${p.toFixed(1)}%`);

/** Margin per product against the last received cost. A product with no cost shows "no cost", never a full margin. */
export default function MarginReport({ data, loading, error }: MarginReportProps) {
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
  const { totals } = data;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Margin by product</CardTitle>
        <p className="text-sm text-muted-foreground">
          Sales less the last received cost. Sales with no recorded cost are left out of the margin and the totals.
        </p>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Product</TableHead>
              <TableHead className="text-right">Sold</TableHead>
              <TableHead className="text-right">Revenue</TableHead>
              <TableHead className="text-right">Cost</TableHead>
              <TableHead className="text-right">Margin</TableHead>
              <TableHead className="text-right">Margin %</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.products.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                  No sales in this period
                </TableCell>
              </TableRow>
            ) : (
              <>
                {data.products.map((p) => (
                  <TableRow key={p.productId}>
                    <TableCell className="font-medium">{p.name}</TableCell>
                    <TableCell className="text-right tabular-nums">{p.quantity}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(p.revenue)}</TableCell>
                    {p.hasCost ? (
                      <>
                        <TableCell className="text-right tabular-nums">{money(p.cost ?? 0)}</TableCell>
                        <TableCell className="text-right tabular-nums">{money(p.margin ?? 0)}</TableCell>
                        <TableCell className="text-right tabular-nums">{percent(p.marginPercent)}</TableCell>
                      </>
                    ) : (
                      <TableCell colSpan={3} className="text-right text-muted-foreground">
                        no cost
                      </TableCell>
                    )}
                  </TableRow>
                ))}
                <TableRow>
                  <TableCell className="font-medium">
                    Total{totals.productsWithoutCost > 0 ? ` (${totals.productsWithoutCost} without cost excluded)` : ''}
                  </TableCell>
                  <TableCell />
                  <TableCell className="text-right font-bold tabular-nums">{money(totals.costedRevenue)}</TableCell>
                  <TableCell className="text-right font-bold tabular-nums">{money(totals.cost)}</TableCell>
                  <TableCell className="text-right font-bold tabular-nums">{money(totals.margin)}</TableCell>
                  <TableCell className="text-right font-bold tabular-nums">{percent(totals.marginPercent)}</TableCell>
                </TableRow>
              </>
            )}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
