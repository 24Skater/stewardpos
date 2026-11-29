import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import AmountPad from '@/components/AmountPad';
import { formatCents } from '@/lib/open-price';

/** Mirrors `GIFT_CARD_MAX_CENTS` on the server, which re-checks every amount. */
export const GIFT_CARD_MAX_CENTS = 1_000_000;
export const DEFAULT_GIFT_CARD_PRESETS_CENTS = [2500, 5000, 10000];

interface GiftCardSellDialogProps {
  open: boolean;
  presetsCents: number[];
  /** Adds one card of this value to the sale; the cashier can add several. */
  onAdd: (amountCents: number) => void;
  onClose: () => void;
}

/** Pick a preset or key a custom amount. Sells an amount, never a product price. */
export default function GiftCardSellDialog({ open, presetsCents, onAdd, onClose }: GiftCardSellDialogProps) {
  const [custom, setCustom] = useState(false);

  if (custom) {
    return (
      <AmountPad
        open={open}
        title="Gift card amount"
        minCents={1}
        maxCents={GIFT_CARD_MAX_CENTS}
        onCancel={() => setCustom(false)}
        onConfirm={(cents) => {
          setCustom(false);
          onAdd(cents);
        }}
      />
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Sell a gift card</DialogTitle>
          <DialogDescription>Choose a value. The code is shown once, after the sale is paid.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-3 gap-2">
          {presetsCents.map((cents) => (
            <Button key={cents} variant="outline" onClick={() => onAdd(cents)}>
              {formatCents(cents)}
            </Button>
          ))}
        </div>
        <Button variant="secondary" onClick={() => setCustom(true)}>
          Custom amount
        </Button>
      </DialogContent>
    </Dialog>
  );
}
