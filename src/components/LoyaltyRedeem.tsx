import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { LoyaltyLookup } from '@/lib/api';
import { formatCents } from '@/lib/open-price';
import { Award } from 'lucide-react';

interface LoyaltyRedeemProps {
  lookup: LoyaltyLookup | undefined;
  /** Points currently set to spend on this sale. */
  redeemPoints: number | null;
  /** What the server's quote says those points take off, in cents; null until it answers. */
  discountCents: number | null;
  /** Why the server refused the last redemption. */
  error: string | null;
  onRedeem: (points: number | null) => void;
}

/**
 * Points and a Redeem button for the customer on the sale. Shown only for the internal provider:
 * with loyalty off or external there is nothing to spend here. The dollar figure is the server's
 * quote, never worked out in the browser.
 */
export default function LoyaltyRedeem({ lookup, redeemPoints, discountCents, error, onRedeem }: LoyaltyRedeemProps) {
  const [draft, setDraft] = useState('');
  if (!lookup || lookup.mode !== 'internal' || !lookup.enabled) return null;

  const min = lookup.minPointsRedemption ?? 1;
  const points = Number(draft);
  const invalid = !Number.isInteger(points) || points < min || points > lookup.points;

  return (
    <div className="space-y-2 rounded-md border border-border bg-muted/40 p-3" data-testid="loyalty-redeem">
      <div className="flex items-center gap-2">
        <Award className="h-4 w-4 text-primary" aria-hidden="true" />
        <p className="text-sm font-medium text-foreground">
          {lookup.points} points{lookup.tier && lookup.tier !== 'standard' ? ` (${lookup.tier})` : ''}
        </p>
      </div>
      {redeemPoints ? (
        <div className="flex items-center justify-between gap-2 text-sm">
          <span>
            Redeeming {redeemPoints} points
            {discountCents !== null ? `: -${formatCents(discountCents)}` : ''}
          </span>
          <Button variant="outline" size="sm" onClick={() => onRedeem(null)}>
            Remove
          </Button>
        </div>
      ) : (
        <div className="space-y-1">
          <Label htmlFor="loyalty-points" className="text-xs text-muted-foreground">
            Points to redeem (minimum {min})
          </Label>
          <div className="flex gap-2">
            <Input
              id="loyalty-points"
              inputMode="numeric"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={lookup.points < min}
            />
            <Button
              size="sm"
              disabled={invalid}
              onClick={() => {
                onRedeem(points);
                setDraft('');
              }}
            >
              Redeem
            </Button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
