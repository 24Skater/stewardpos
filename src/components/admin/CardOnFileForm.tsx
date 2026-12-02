import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { Button } from '@/components/ui/button';

interface Props {
  publishableKey: string;
  clientSecret: string;
  /** Called with the confirmed SetupIntent id (`seti_...`). */
  onConfirmed: (setupIntentId: string) => Promise<void>;
  busy: boolean;
  failure: string | null;
}

function PaymentForm({ onConfirmed, busy, failure }: Pick<Props, 'onConfirmed' | 'busy' | 'failure'>) {
  const stripe = useStripe();
  const elements = useElements();
  const [stripeError, setStripeError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!stripe || !elements) return;
    setStripeError(null);
    setConfirming(true);
    try {
      const { error, setupIntent } = await stripe.confirmSetup({ elements, redirect: 'if_required' });
      if (error) setStripeError(error.message ?? 'The card could not be saved');
      else if (setupIntent?.status === 'succeeded') await onConfirmed(setupIntent.id);
      else setStripeError('The card setup was not completed');
    } finally {
      setConfirming(false);
    }
  };

  const error = stripeError ?? failure;
  return (
    <form onSubmit={submit} className="space-y-4">
      <PaymentElement />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={!stripe || confirming || busy}>Save card</Button>
    </form>
  );
}

/** Loaded on demand (React.lazy) so Stripe.js and its React bindings stay out of the main bundle. */
export default function CardOnFileForm({ publishableKey, clientSecret, ...rest }: Props) {
  const stripePromise = useMemo(() => loadStripe(publishableKey), [publishableKey]);
  return (
    <Elements stripe={stripePromise} options={{ clientSecret }}>
      <PaymentForm {...rest} />
    </Elements>
  );
}
