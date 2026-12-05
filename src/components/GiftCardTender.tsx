import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Loader2, X } from 'lucide-react';
import { giftCardErrorMessage, giftCardsApi } from '@/lib/api';
import type { AppliedGiftCard } from '@/lib/register-math';

interface GiftCardTenderProps {
  applied: AppliedGiftCard | null;
  /** Dollars of the sale this card is covering. */
  appliedAmount: number;
  onApply: (card: AppliedGiftCard) => void;
  onRemove: () => void;
}

/** A gift card as a tender: look the code up, then it covers what it can and the rest goes to the chosen method. */
export default function GiftCardTender({ applied, appliedAmount, onApply, onRemove }: GiftCardTenderProps) {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = async () => {
    const typed = code.trim();
    if (!typed) return;
    setLoading(true);
    setError(null);
    try {
      const card = await giftCardsApi.lookup(typed);
      if (card.status !== 'active' || card.balanceCents <= 0) {
        setError(`That gift card is ${card.status === 'active' ? 'empty' : card.status}.`);
        return;
      }
      onApply({ code: typed, last4: card.last4, balanceCents: card.balanceCents });
      setCode('');
    } catch (err: unknown) {
      setError(giftCardErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="border-t pt-4">
      <Label htmlFor="giftCardCode" className="text-sm font-medium mb-3 block">
        Gift Card
      </Label>
      {applied ? (
        <div className="flex items-center justify-between rounded-md bg-accent/10 px-3 py-2">
          <div>
            <p className="text-sm font-medium">Card ending {applied.last4}</p>
            <p className="text-xs text-muted-foreground">
              ${appliedAmount.toFixed(2)} applied
              {Math.round(appliedAmount * 100) < applied.balanceCents &&
                ` — $${((applied.balanceCents - Math.round(appliedAmount * 100)) / 100).toFixed(2)} stays on the card`}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onRemove} aria-label="Remove the applied gift card">
            <X className="w-4 h-4" />
          </Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Input
            id="giftCardCode"
            placeholder="Gift card code"
            autoComplete="off"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            onKeyDown={(e) => e.key === 'Enter' && void apply()}
          />
          <Button data-testid="apply-gift-card" variant="outline" onClick={() => void apply()} disabled={loading}>
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Apply'}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
