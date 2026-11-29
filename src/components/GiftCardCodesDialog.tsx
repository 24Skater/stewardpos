import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { GiftCardIssued } from '@/lib/api';
import { formatCents } from '@/lib/open-price';
import { Printer } from 'lucide-react';

interface GiftCardCodesDialogProps {
  /** Held in component state by the caller and dropped on close; never stored or logged. */
  cards: GiftCardIssued[];
  onClose: () => void;
}

const amountOf = (card: GiftCardIssued): number => card.amountCents ?? card.balanceCents ?? 0;

/** Opens a bare window with just the codes (built with DOM text nodes, so nothing is parsed as HTML). */
function printCodes(cards: GiftCardIssued[]): void {
  const win = window.open('', '_blank', 'width=360,height=480');
  if (!win) return;
  win.document.title = 'Gift card';
  win.document.body.style.fontFamily = "'Courier New', monospace";
  for (const card of cards) {
    const block = win.document.createElement('p');
    block.textContent = `Gift card ${formatCents(amountOf(card))}\n${card.code}`;
    block.style.whiteSpace = 'pre-line';
    win.document.body.appendChild(block);
  }
  win.print();
}

/** The one place a sold card's code is shown. It will not be shown again, so the cashier prints or copies it now. */
export default function GiftCardCodesDialog({ cards, onClose }: GiftCardCodesDialogProps) {
  return (
    <Dialog open={cards.length > 0} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Gift card codes</DialogTitle>
          <DialogDescription>
            This is the only time the code is shown. Print it or give it to the customer before closing.
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-3">
          {cards.map((card) => (
            <li key={card.id} className="rounded-md border p-3">
              <p className="text-sm text-muted-foreground">{formatCents(amountOf(card))}</p>
              <p className="font-mono text-lg font-semibold tracking-wider" data-testid="gift-card-code">
                {card.code}
              </p>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={() => printCodes(cards)}>
            <Printer className="mr-2 h-4 w-4" aria-hidden="true" />
            Print
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
