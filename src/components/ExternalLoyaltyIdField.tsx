import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { loyaltyApi } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

/**
 * The customer's member id in an outside loyalty system. Shown only when the store's loyalty
 * provider is external; the id is stored, never interpreted. Saves on its own button because the
 * route is separate from the customer record.
 */
export default function ExternalLoyaltyIdField({ customerId }: { customerId: string }) {
  const [external, setExternal] = useState(false);
  const [saved, setSaved] = useState('');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => {
    let live = true;
    loyaltyApi
      .lookup(customerId)
      .then((lookup) => {
        if (!live || lookup.mode !== 'external') return;
        setExternal(true);
        setSaved(lookup.externalId ?? '');
        setValue(lookup.externalId ?? '');
      })
      // Not external, or loyalty unavailable: there is no field to show.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [customerId]);

  if (!external) return null;

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const next = value.trim() || null;
      await loyaltyApi.setExternalId(customerId, next);
      setSaved(next ?? '');
      setValue(next ?? '');
      setMessage({ text: 'Member id saved', isError: false });
    } catch (error: unknown) {
      setMessage({ text: getErrorMessage(error, 'The member id could not be saved'), isError: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <Label htmlFor="loyalty-external-id">Loyalty member id</Label>
      <div className="flex gap-2">
        <Input
          id="loyalty-external-id"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Id in your loyalty system"
        />
        <Button type="button" variant="outline" disabled={busy || value.trim() === saved} onClick={save}>
          Save member id
        </Button>
      </div>
      {message && (
        <p role={message.isError ? 'alert' : 'status'} className={message.isError ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
          {message.text}
        </p>
      )}
    </div>
  );
}
