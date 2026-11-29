import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { giftCardErrorMessage, giftCardsApi, type GiftCard } from '@/lib/api';
import { formatCents } from '@/lib/open-price';

interface GiftCardBalanceDialogProps {
  open: boolean;
  onClose: () => void;
  /** `discounts.write`: shows reload and void. The server enforces it either way. */
  canManage: boolean;
}

/** Balance check by code, with reload and void for managers. Shows last four, never the code back. */
export default function GiftCardBalanceDialog({ open, onClose, canManage }: GiftCardBalanceDialogProps) {
  const [code, setCode] = useState('');
  const [card, setCard] = useState<GiftCard | null>(null);
  const [reloadDollars, setReloadDollars] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err: unknown) {
      setError(giftCardErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const check = () =>
    run(async () => {
      setCard(await giftCardsApi.lookup(code.trim()));
      setCode('');
    });

  const reload = () =>
    run(async () => {
      const cents = Math.round(parseFloat(reloadDollars) * 100);
      if (!card || !Number.isFinite(cents) || cents <= 0) throw new Error('Enter an amount to add');
      setCard({ ...card, ...(await giftCardsApi.reload(card.id, cents)) });
      setReloadDollars('');
    });

  const voidCard = () =>
    run(async () => {
      if (card) setCard({ ...card, ...(await giftCardsApi.void(card.id)) });
    });

  const close = () => {
    setCard(null);
    setCode('');
    setError(null);
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Gift card balance</DialogTitle>
          <DialogDescription>Enter or scan the code.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Label htmlFor="balanceCode" className="sr-only">
            Gift card code
          </Label>
          <Input
            id="balanceCode"
            placeholder="Gift card code"
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            onKeyDown={(e) => e.key === 'Enter' && void check()}
          />
          <Button onClick={() => void check()} disabled={busy || !code.trim()}>
            Check
          </Button>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {card && (
          <div className="space-y-3 rounded-md border p-3" data-testid="gift-card-result">
            <p className="text-sm">Card ending {card.last4}</p>
            <p className="text-2xl font-semibold tabular-nums">{formatCents(card.balanceCents)}</p>
            <p className="text-sm text-muted-foreground capitalize">
              {card.status}
              {card.expiresAt ? `, expires ${new Date(card.expiresAt).toLocaleDateString()}` : ', no expiry'}
            </p>
            {canManage && card.status === 'active' && (
              <div className="space-y-2 border-t pt-3">
                <Label htmlFor="reloadAmount">Add value ($)</Label>
                <div className="flex gap-2">
                  <Input
                    id="reloadAmount"
                    inputMode="decimal"
                    value={reloadDollars}
                    onChange={(e) => setReloadDollars(e.target.value)}
                  />
                  <Button onClick={() => void reload()} disabled={busy}>
                    Reload
                  </Button>
                </div>
                <Button variant="destructive" size="sm" onClick={() => void voidCard()} disabled={busy}>
                  Void card
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
