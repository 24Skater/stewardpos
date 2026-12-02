import { Button } from '@/components/ui/button';

interface MembershipCreditTenderProps {
  /** The member's prepaid credit left, in cents; nothing shows at zero. */
  creditCents: number;
  /** Dollars of the sale the credit is covering. */
  appliedAmount: number;
  on: boolean;
  onToggle: (on: boolean) => void;
}

/** A member's prepaid credit as a tender: it covers what it can and the rest goes to the chosen method. */
export default function MembershipCreditTender({ creditCents, appliedAmount, on, onToggle }: MembershipCreditTenderProps) {
  if (creditCents <= 0) return null;
  const leftCents = creditCents - Math.round(appliedAmount * 100);
  return (
    <div className="border-t pt-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">Membership credit</p>
          <p className="text-xs text-muted-foreground">
            {on
              ? `$${appliedAmount.toFixed(2)} applied — $${(leftCents / 100).toFixed(2)} stays on the membership`
              : `$${(creditCents / 100).toFixed(2)} available`}
          </p>
        </div>
        <Button
          data-testid="toggle-membership-credit"
          variant={on ? 'default' : 'outline'}
          aria-pressed={on}
          onClick={() => onToggle(!on)}
        >
          {on ? 'Remove' : 'Use credit'}
        </Button>
      </div>
    </div>
  );
}
