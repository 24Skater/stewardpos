import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useBeginCardSetup, useSaveCard } from '@/hooks/queries';
import { getErrorMessage } from '@/lib/errors';

const CardOnFileForm = lazy(() => import('./CardOnFileForm'));

interface Props {
  subscriptionId: string;
  customerName: string;
  publishableKey: string;
  onClose: () => void;
}

/** Starts a SetupIntent on open, then lets Stripe collect the card; only the confirmed `seti_...` id reaches our server. */
export default function CardOnFileDialog({ subscriptionId, customerName, publishableKey, onClose }: Props) {
  const { mutateAsync: begin } = useBeginCardSetup();
  const save = useSaveCard();
  const [clientSecret, setClientSecret] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    begin(subscriptionId).then(
      (result) => setClientSecret(result.clientSecret),
      (err: unknown) => setFailure(getErrorMessage(err, 'Card setup could not be started'))
    );
  }, [begin, subscriptionId]);

  const onConfirmed = async (setupToken: string) => {
    setFailure(null);
    try {
      await save.mutateAsync({ id: subscriptionId, setupToken });
      onClose();
    } catch (err: unknown) {
      setFailure(getErrorMessage(err, 'The card could not be saved'));
    }
  };

  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add card</DialogTitle>
          <DialogDescription>{`Renewals for ${customerName} will be charged to this card. The card goes to Stripe, not to this server.`}</DialogDescription>
        </DialogHeader>
        {clientSecret ? (
          <Suspense fallback={<p className="text-sm text-muted-foreground">Loading card form</p>}>
            <CardOnFileForm publishableKey={publishableKey} clientSecret={clientSecret} onConfirmed={onConfirmed} busy={save.isPending} failure={failure} />
          </Suspense>
        ) : failure ? (
          <p role="alert" className="text-sm text-destructive">{failure}</p>
        ) : (
          <p className="text-sm text-muted-foreground">Starting card setup</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
