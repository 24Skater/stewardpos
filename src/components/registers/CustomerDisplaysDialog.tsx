import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import {
  useCreateCustomerDisplay,
  useCustomerDisplays,
  useRevokeCustomerDisplay,
  useSetDisplayTouch,
} from '@/hooks/queries';
import { getErrorMessage } from '@/lib/errors';
import type { CreatedCustomerDisplay } from '@/lib/api';

interface CustomerDisplaysDialogProps {
  registerId: string;
  registerCode: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canWrite: boolean;
}

/** Pair, switch to touch, and revoke the customer-facing screens of one register. */
export default function CustomerDisplaysDialog({ registerId, registerCode, open, onOpenChange, canWrite }: CustomerDisplaysDialogProps) {
  const { toast } = useToast();
  const displays = useCustomerDisplays(registerId, open);
  const create = useCreateCustomerDisplay();
  const setTouch = useSetDisplayTouch();
  const revoke = useRevokeCustomerDisplay();
  const [newIsTouch, setNewIsTouch] = useState(false);
  const [issued, setIssued] = useState<CreatedCustomerDisplay | null>(null);

  const fail = (title: string, error: unknown) =>
    toast({ title, description: getErrorMessage(error, 'Please try again'), variant: 'destructive' });

  const addDisplay = async () => {
    try {
      setIssued(await create.mutateAsync({ registerId, isTouch: newIsTouch }));
    } catch (error) {
      fail('Could not create a pairing code', error);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setIssued(null);
        onOpenChange(next);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Customer display for {registerCode}</DialogTitle>
          <DialogDescription>
            Open <span className="font-mono">/display</span> on the second screen and enter a code. A touch screen can also take tips when tips are on.
          </DialogDescription>
        </DialogHeader>

        {issued && (
          <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800" role="status">
            <p className="font-mono text-2xl tracking-widest">{issued.formattedCode}</p>
            <p className="text-sm">Shown once, and it expires in 15 minutes.</p>
          </div>
        )}

        <ul aria-label="Paired displays" className="space-y-2">
          {(displays.data ?? []).map((display, index) => (
            <li key={display.id} className="flex items-center justify-between rounded-md border border-border p-2">
              <span className="text-sm">
                Display {index + 1} <span className="text-muted-foreground">({display.paired ? 'paired' : 'waiting for code'})</span>
              </span>
              <span className="flex items-center gap-3">
                <Label className="flex items-center gap-2 text-sm">
                  Touch
                  <Switch
                    checked={display.isTouch}
                    disabled={!canWrite || setTouch.isPending}
                    aria-label={`Touch screen for display ${index + 1}`}
                    onCheckedChange={(isTouch) =>
                      setTouch.mutate({ id: display.id, isTouch }, { onError: (error) => fail('Could not change the display', error) })
                    }
                  />
                </Label>
                {canWrite && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive"
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate(display.id, { onError: (error) => fail('Could not revoke the display', error) })}
                  >
                    Revoke
                  </Button>
                )}
              </span>
            </li>
          ))}
          {displays.data?.length === 0 && <li className="text-sm text-muted-foreground">No displays yet.</li>}
        </ul>

        {canWrite && (
          <div className="flex items-center justify-between border-t border-border pt-3">
            <Label className="flex items-center gap-2 text-sm">
              <Switch checked={newIsTouch} onCheckedChange={setNewIsTouch} aria-label="New display is a touch screen" />
              Touch screen
            </Label>
            <Button onClick={addDisplay} disabled={create.isPending}>Add display</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
