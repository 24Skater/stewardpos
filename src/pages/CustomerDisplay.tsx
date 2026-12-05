import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCustomerDisplay } from '@/hooks/useCustomerDisplay';
import { formatCents } from '@/lib/customer-display-client';
import { getErrorMessage } from '@/lib/errors';
import type { DisplaySnapshot, DisplayTipPrompt } from '@/lib/api/display';
import type { TipRequest } from '@/lib/tips';

/**
 * The screen a customer sees: shop branding while idle, the sale as the register rings it, tip buttons on
 * a touch screen, and a thank-you. It only ever shows what the server sent; there is no price, cost or
 * staff name here to leak because none is in the snapshot.
 */

function Brand({ snapshot }: { snapshot: DisplaySnapshot | null }) {
  const branding = snapshot?.branding;
  return (
    <div className="flex flex-col items-center gap-6 text-center">
      {branding?.logoUrl && <img src={branding.logoUrl} alt="" className="max-h-48 max-w-[60vw] object-contain" />}
      {branding?.storeName && <p className="font-serif text-5xl tracking-tight">{branding.storeName}</p>}
    </div>
  );
}

function PairForm({ onPair }: { onPair: (code: string) => Promise<void> }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onPair(code);
    } catch (failure) {
      setError(getErrorMessage(failure, 'That code did not work'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mx-auto flex max-w-sm flex-col gap-4">
      <h1 className="text-2xl font-semibold">Pair this screen</h1>
      <p className="text-sm text-muted-foreground">
        Enter the code from Admin, Registers, Customer displays. Or open this screen from the register window to mirror it.
      </p>
      <Label htmlFor="display-code">Pairing code</Label>
      <Input id="display-code" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" className="font-mono text-lg tracking-widest" />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={busy || code.trim() === ''}>Pair</Button>
    </form>
  );
}

function TipPrompt({ prompt, onChoose }: { prompt: DisplayTipPrompt; onChoose: (tip: TipRequest) => Promise<void> }) {
  const [custom, setCustom] = useState('');
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (tip: TipRequest) => {
    setError(null);
    try {
      await onChoose(tip);
    } catch (failure) {
      setError(getErrorMessage(failure, 'That tip could not be added'));
    }
  };
  const customCents = Math.round(parseFloat(custom) * 100);
  const customOk = Number.isFinite(customCents) && customCents > 0 && customCents <= prompt.maxCustomCents;

  if (dismissed) return null;
  return (
    <section aria-labelledby="tip-heading" className="mt-8 rounded-lg border-2 border-foreground p-6">
      <h2 id="tip-heading" className="mb-4 text-2xl font-semibold">Add a tip?</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {prompt.options.map((option) => (
          <Button key={option.presetBps} type="button" className="h-20 flex-col text-xl" onClick={() => choose({ presetBps: option.presetBps })}>
            <span>{option.presetBps / 100}%</span>
            <span className="text-sm font-normal">{formatCents(option.tipCents)}</span>
          </Button>
        ))}
        <Button type="button" variant="outline" className="h-20 text-xl" onClick={() => setDismissed(true)}>No tip</Button>
      </div>
      {prompt.allowCustom && (
        <div className="mt-4 flex items-end gap-3">
          <div className="grow">
            <Label htmlFor="custom-tip">Other amount ($)</Label>
            <Input id="custom-tip" inputMode="decimal" value={custom} onChange={(e) => setCustom(e.target.value)} className="h-14 text-xl" />
          </div>
          <Button type="button" className="h-14" disabled={!customOk} onClick={() => choose({ amountCents: customCents })}>Add tip</Button>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-destructive">{error}</p>}
    </section>
  );
}

function Sale({ snapshot, onChoose }: { snapshot: DisplaySnapshot; onChoose: (tip: TipRequest) => Promise<void> }) {
  const rows: Array<[string, number]> = [['Subtotal', snapshot.subtotalCents]];
  if (snapshot.discountCents > 0) rows.push(['Discount', -snapshot.discountCents]);
  rows.push(['Tax', snapshot.taxCents]);
  if (snapshot.tipCents > 0) rows.push(['Tip', snapshot.tipCents]);

  return (
    <div className="mx-auto w-full max-w-3xl">
      <ul className="divide-y">
        {snapshot.lines.map((line, index) => (
          <li key={index} className="flex items-baseline justify-between gap-4 py-3 text-2xl">
            <span>
              {line.quantity > 1 && <span className="mr-2 text-muted-foreground">{line.quantity} x</span>}
              {line.name}
              {line.options.length > 0 && <span className="block text-base text-muted-foreground">{line.options.join(', ')}</span>}
            </span>
            <span className="tabular-nums">{formatCents(line.totalCents)}</span>
          </li>
        ))}
      </ul>
      <dl className="mt-6 space-y-1 text-xl text-muted-foreground">
        {rows.map(([label, cents]) => (
          <div key={label} className="flex justify-between">
            <dt>{label}</dt>
            <dd className="tabular-nums">{formatCents(cents)}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 flex justify-between border-t-4 border-foreground pt-3 text-5xl font-semibold">
        <span>Total</span>
        <span className="tabular-nums">{formatCents(snapshot.totalCents)}</span>
      </p>
      {snapshot.paymentStatus === 'paying' && <p role="status" className="mt-4 text-2xl">Processing payment...</p>}
      {snapshot.tipPrompt && <TipPrompt prompt={snapshot.tipPrompt} onChoose={onChoose} />}
    </div>
  );
}

export default function CustomerDisplay() {
  const { snapshot, connection, pair, choose } = useCustomerDisplay();

  useEffect(() => {
    document.title = 'Customer display';
  }, []);

  let body: React.ReactNode;
  if (connection === 'unpaired' && !snapshot) body = <PairForm onPair={pair} />;
  else if (snapshot?.thankYou) body = <p className="text-center font-serif text-7xl">Thank you</p>;
  else if (snapshot && snapshot.lines.length > 0) body = <Sale snapshot={snapshot} onChoose={choose} />;
  else body = <Brand snapshot={snapshot} />;

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-background p-8 text-foreground">
      {body}
      {connection === 'offline' && <p role="status" className="fixed bottom-4 text-sm text-muted-foreground">Reconnecting...</p>}
    </main>
  );
}
