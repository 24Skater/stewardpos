import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { useCreateDisplay, useDisplays, useRevokeDisplay, useSetDisplayTouch } from '@/hooks/queries/useDisplays';
import { getErrorMessage } from '@/lib/errors';
import type { DisplayPairingCode } from '@/lib/api/display';

interface RegisterDisplaysProps {
  registerId: string;
  registerCode: string;
  onClose: () => void;
}

/**
 * The customer displays paired to one register: add one (a pairing code, shown once), switch it between
 * read-only and touch, revoke it. A touch display may offer the customer a tip choice; a read-only one
 * only shows the sale.
 */
export default function RegisterDisplays({ registerId, registerCode, onClose }: RegisterDisplaysProps) {
  const { toast } = useToast();
  const displays = useDisplays(registerId);
  const create = useCreateDisplay(registerId);
  const setTouch = useSetDisplayTouch(registerId);
  const revoke = useRevokeDisplay(registerId);
  const [newIsTouch, setNewIsTouch] = useState(false);
  const [issued, setIssued] = useState<DisplayPairingCode | null>(null);

  const fail = (title: string, error: unknown) =>
    toast({ title, description: getErrorMessage(error, 'Try again.'), variant: 'destructive' });

  const add = async () => {
    try {
      setIssued(await create.mutateAsync(newIsTouch));
    } catch (error) {
      fail('Could not create a pairing code', error);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Customer displays for {registerCode}</DialogTitle>
          <DialogDescription>
            Open <span className="font-mono">/display</span> on the second screen and enter a pairing code.
          </DialogDescription>
        </DialogHeader>

        {issued && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-center text-amber-800">
            <p className="font-mono text-3xl font-bold tracking-[0.2em]">{issued.formattedCode}</p>
            <p className="mt-1 text-sm">Shown once. Expires {new Date(issued.expiresAt).toLocaleTimeString()}.</p>
          </div>
        )}

        <ul className="divide-y" aria-label="Paired displays">
          {(displays.data ?? []).map((display, index) => (
            <li key={display.id} className="flex items-center justify-between gap-3 py-2">
              <span>
                Display {index + 1}
                <span className="ml-2 text-sm text-muted-foreground">{display.status === 'paired' ? 'Paired' : 'Waiting for code'}</span>
              </span>
              <span className="flex items-center gap-3">
                <Label htmlFor={`touch-${display.id}`} className="text-sm">Touch screen</Label>
                <Switch
                  id={`touch-${display.id}`}
                  checked={display.isTouch}
                  onCheckedChange={(isTouch) =>
                    setTouch.mutate({ displayId: display.id, isTouch }, { onError: (error) => fail('Could not update the display', error) })
                  }
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive"
                  aria-label={`Revoke display ${index + 1}`}
                  onClick={() => revoke.mutate(display.id, { onError: (error) => fail('Could not revoke the display', error) })}
                >
                  Revoke
                </Button>
              </span>
            </li>
          ))}
          {displays.data?.length === 0 && <li className="py-2 text-sm text-muted-foreground">No displays yet.</li>}
        </ul>

        <div className="flex items-center justify-between gap-3 border-t pt-3">
          <span className="flex items-center gap-2">
            <Switch id="new-display-touch" checked={newIsTouch} onCheckedChange={setNewIsTouch} />
            <Label htmlFor="new-display-touch">New display is a touch screen</Label>
          </span>
          <Button onClick={add} disabled={create.isPending}>Add display</Button>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
