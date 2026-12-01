import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatCents } from '@/lib/open-price';
import type { TipRequest } from '@/lib/tips';
import type { DisplayView } from '@/lib/api';

interface DisplayScreenProps {
  view: DisplayView | null;
  /** Present only on a touch display that holds a token; the same-browser fallback never offers tips. */
  onTip?: (tip: TipRequest) => void;
}

const percent = (bps: number) => `${bps / 100}%`;

function Idle({ brand }: { brand: DisplayView['brand'] | undefined }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 text-center">
      {brand?.logoUrl && <img src={brand.logoUrl} alt="" className="max-h-40 max-w-[60%] object-contain" />}
      <h1 className="text-5xl font-semibold tracking-tight">{brand?.storeName ?? 'Welcome'}</h1>
    </div>
  );
}

function TipButtons({ prompt, onTip }: { prompt: NonNullable<DisplayView['tipPrompt']>; onTip: (tip: TipRequest) => void }) {
  const [custom, setCustom] = useState('');
  const submitCustom = () => {
    const cents = Math.round(parseFloat(custom) * 100);
    if (Number.isFinite(cents) && cents > 0) onTip({ amountCents: cents });
  };
  return (
    <section aria-label="Add a tip" className="mt-6 border-t border-border pt-5">
      <p className="mb-3 text-lg text-muted-foreground">Add a tip</p>
      <div className="flex flex-wrap gap-3">
        <Button size="lg" variant={prompt.selectedCents === 0 ? 'default' : 'outline'} className="h-16 min-w-28 text-lg" onClick={() => onTip({ presetBps: 0 })}>
          No tip
        </Button>
        {prompt.presets.map((preset) => (
          <Button
            key={preset.bps}
            size="lg"
            variant={prompt.selectedCents === preset.cents && prompt.selectedCents > 0 ? 'default' : 'outline'}
            className="h-16 min-w-28 flex-col text-lg"
            onClick={() => onTip({ presetBps: preset.bps })}
          >
            {percent(preset.bps)}
            <span className="text-sm opacity-70">{formatCents(preset.cents)}</span>
          </Button>
        ))}
        {prompt.allowCustom && (
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              submitCustom();
            }}
          >
            <Input
              aria-label="Custom tip in dollars"
              inputMode="decimal"
              className="h-16 w-32 text-lg"
              placeholder="$ other"
              value={custom}
              onChange={(event) => setCustom(event.target.value)}
            />
            <Button type="submit" size="lg" variant="outline" className="h-16 text-lg">
              Add
            </Button>
          </form>
        )}
      </div>
    </section>
  );
}

/** What the customer sees. Pure: everything comes from the server-priced view. */
export default function DisplayScreen({ view, onTip }: DisplayScreenProps) {
  if (!view || (view.lines.length === 0 && !view.thankYou)) return <Idle brand={view?.brand} />;

  if (view.thankYou) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 text-center" role="status">
        <h1 className="text-6xl font-semibold tracking-tight">Thank you</h1>
        <p className="text-2xl text-muted-foreground">{view.brand.storeName ? `See you again at ${view.brand.storeName}` : 'See you again soon'}</p>
      </div>
    );
  }

  const row = (label: string, cents: number, emphasis = false) => (
    <div className={`flex justify-between ${emphasis ? 'text-4xl font-semibold' : 'text-xl text-muted-foreground'}`}>
      <dt>{label}</dt>
      <dd className="tabular-nums">{formatCents(cents)}</dd>
    </div>
  );

  return (
    <div className="mx-auto flex h-full max-w-4xl flex-col p-8">
      <ul aria-label="Your items" className="flex-1 space-y-3 overflow-y-auto">
        {view.lines.map((line, index) => (
          <li key={`${line.name}-${index}`} className="flex justify-between text-2xl">
            <span>
              {line.quantity > 1 && <span className="mr-3 text-muted-foreground">{line.quantity} x</span>}
              {line.name}
            </span>
            <span className="tabular-nums">{formatCents(line.lineTotalCents)}</span>
          </li>
        ))}
      </ul>
      <dl className="mt-6 space-y-2 border-t border-border pt-5">
        {row('Subtotal', view.subtotalCents)}
        {view.discountCents > 0 && row('Discount', -view.discountCents)}
        {row('Tax', view.taxCents)}
        {view.tipCents > 0 && row('Tip', view.tipCents)}
        {row('Total', view.totalCents, true)}
      </dl>
      {view.paymentStatus === 'paying' && <p role="status" className="mt-4 text-center text-2xl">Please complete your payment</p>}
      {view.tipPrompt && onTip && <TipButtons prompt={view.tipPrompt} onTip={onTip} />}
    </div>
  );
}
