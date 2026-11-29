import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCents, type CentsBounds } from "@/lib/open-price";

interface AmountPadProps extends CentsBounds {
  open: boolean;
  /** What is being priced, e.g. the item name. */
  title: string;
  onConfirm: (cents: number) => void;
  onCancel: () => void;
}

// Digits shift in from the right, like a till keypad: 2, 5, 0 reads $2.50.
const MAX_DIGITS = 8;
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "00", "0"] as const;

/** Keypad for a cashier-entered price. The server re-checks the amount against its own bounds. */
export default function AmountPad({ open, title, minCents, maxCents, onConfirm, onCancel }: AmountPadProps) {
  const [digits, setDigits] = useState("");
  useEffect(() => {
    if (open) setDigits("");
  }, [open]);

  const cents = digits === "" ? 0 : parseInt(digits, 10);
  const inRange = cents >= minCents && cents <= maxCents;
  const hint = digits === "" || inRange ? `${formatCents(minCents)} to ${formatCents(maxCents)}` : `Must be ${formatCents(minCents)} to ${formatCents(maxCents)}`;

  const press = (key: string) => setDigits((current) => (current + key).replace(/^0+/, "").slice(0, MAX_DIGITS));

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="max-w-xs">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Enter the price for one.</DialogDescription>
        </DialogHeader>
        <div className="text-center">
          <output aria-label="Amount" className="block text-4xl font-semibold tabular-nums">
            {formatCents(cents)}
          </output>
          <p role={digits !== "" && !inRange ? "alert" : undefined} className={`mt-1 text-xs ${digits !== "" && !inRange ? "text-destructive" : "text-muted-foreground"}`}>
            {hint}
          </p>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {KEYS.map((key) => (
            <Button key={key} type="button" variant="outline" className="h-12 text-lg" onClick={() => press(key)}>
              {key}
            </Button>
          ))}
          <Button type="button" variant="outline" className="h-12" aria-label="Backspace" onClick={() => setDigits((d) => d.slice(0, -1))}>
            Del
          </Button>
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="ghost" onClick={() => setDigits("")}>
            Clear
          </Button>
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" disabled={!inRange} onClick={() => onConfirm(cents)}>
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
