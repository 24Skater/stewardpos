import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import AmountPad from '@/components/AmountPad';
import { formatCents } from '@/lib/open-price';
import { roundUpCents } from '@/lib/donation';

interface DonationDialogProps {
  open: boolean;
  label: string;
  presetsCents: number[];
  maxCents: number;
  /** The sale before any donation, in cents; the round-up is worked out from it. */
  saleCents: number;
  /** The donation already on the sale, in cents, if any. */
  currentCents: number | null;
  /** Sets the one donation on the sale; choosing again replaces it. */
  onSet: (amountCents: number) => void;
  onRemove: () => void;
  onClose: () => void;
}

/** Pick a preset, round up, or key a custom amount. Only an amount is sent; the server checks it. */
export default function DonationDialog({
  open, label, presetsCents, maxCents, saleCents, currentCents, onSet, onRemove, onClose,
}: DonationDialogProps) {
  const [custom, setCustom] = useState(false);
  const roundUp = roundUpCents(saleCents);

  if (custom) {
    return (
      <AmountPad
        open={open}
        title={`${label} amount`}
        minCents={1}
        maxCents={maxCents}
        onCancel={() => setCustom(false)}
        onConfirm={(cents) => {
          setCustom(false);
          onSet(cents);
        }}
      />
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Add {label.toLowerCase()}</DialogTitle>
          <DialogDescription>
            {currentCents === null ? 'One per sale; it is not taxed.' : `Now ${formatCents(currentCents)}. Choosing again replaces it.`}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-3 gap-2">
          {presetsCents.map((cents) => (
            <Button key={cents} variant="outline" onClick={() => onSet(cents)}>
              {formatCents(cents)}
            </Button>
          ))}
        </div>
        {roundUp !== null && (
          <Button variant="outline" onClick={() => onSet(roundUp)}>
            Round up ({formatCents(roundUp)})
          </Button>
        )}
        <Button variant="secondary" onClick={() => setCustom(true)}>
          Custom amount
        </Button>
        {currentCents !== null && (
          <Button variant="ghost" className="text-destructive" onClick={onRemove}>
            Remove {label.toLowerCase()}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
