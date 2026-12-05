import { useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import AdminLayout from '@/components/AdminLayout';
import { useGiftCardHistory, useGiftCardList, useSettings } from '@/hooks/queries';
import { formatCents } from '@/lib/open-price';
import { getErrorMessage } from '@/lib/errors';
import type { GiftCard } from '@/lib/api';

const PAGE_SIZE = 25;
const formatDate = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleDateString() : '-');

/** The ledger rows of one card. Kind and signed amount only; there is no code to show. */
function CardHistory({ card, onClose }: { card: GiftCard; onClose: () => void }) {
  const { data, isLoading, error } = useGiftCardHistory(card.id);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Card ending {card.last4}</DialogTitle>
          <DialogDescription>Every movement on this card, newest first.</DialogDescription>
        </DialogHeader>
        {isLoading && <p className="text-muted-foreground">Loading history</p>}
        {error && <p role="alert">{getErrorMessage(error, 'The history could not be loaded')}</p>}
        {data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Kind</TableHead>
                <TableHead className="text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell>{new Date(entry.createdAt).toLocaleString()}</TableCell>
                  <TableCell className="capitalize">{entry.kind}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {entry.amountCents < 0 ? '-' : ''}
                    {formatCents(Math.abs(entry.amountCents))}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </DialogContent>
    </Dialog>
  );
}

export default function AdminGiftCards() {
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<GiftCard | null>(null);
  const settings = useSettings();
  const list = useGiftCardList(PAGE_SIZE, offset);
  const featureOn = settings.data?.features?.giftCards === true;
  const total = list.data?.total ?? 0;
  const lastShown = Math.min(offset + PAGE_SIZE, total);

  return (
    <AdminLayout>
      <div className="p-8">
        <h1 className="text-3xl font-bold text-foreground">Gift cards</h1>
        <p className="mb-6 text-muted-foreground">Balance, status and history. Codes are shown once at sale and cannot be recovered.</p>

        {settings.data && !featureOn ? (
          <Card>
            <CardHeader>
              <CardTitle>Gift cards are off</CardTitle>
              <CardDescription>Switch on Gift cards in Settings, Features to sell and redeem them.</CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <Card>
            <CardContent className="pt-6">
              {list.error && <p role="alert">{getErrorMessage(list.error, 'The cards could not be loaded')}</p>}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Card</TableHead>
                    <TableHead className="text-right">Balance</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Expires</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.data?.cards.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                        No gift cards yet
                      </TableCell>
                    </TableRow>
                  )}
                  {list.data?.cards.map((card) => (
                    <TableRow key={card.id}>
                      <TableCell className="font-mono">Ending {card.last4}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatCents(card.balanceCents)}</TableCell>
                      <TableCell>
                        <Badge variant={card.status === 'active' ? 'default' : 'secondary'}>{card.status}</Badge>
                      </TableCell>
                      <TableCell>{formatDate(card.expiresAt)}</TableCell>
                      <TableCell>{formatDate(card.createdAt)}</TableCell>
                      <TableCell>
                        <Button variant="ghost" size="sm" onClick={() => setSelected(card)} aria-label={`History of the card ending ${card.last4}`}>
                          History
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              <div className="mt-4 flex items-center justify-between">
                <p className="text-sm text-muted-foreground">
                  {total === 0 ? 'No cards' : `Showing ${offset + 1}-${lastShown} of ${total}`}
                </p>
                <div className="flex gap-2">
                  <Button variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
                    Previous
                  </Button>
                  <Button variant="outline" disabled={lastShown >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>
                    Next
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        )}
        {selected && <CardHistory card={selected} onClose={() => setSelected(null)} />}
      </div>
    </AdminLayout>
  );
}
