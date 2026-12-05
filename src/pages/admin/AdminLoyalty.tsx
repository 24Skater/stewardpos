import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import AdminLayout from '@/components/AdminLayout';
import { useLoyaltyProgram, useSaveLoyaltyProgram } from '@/hooks/queries';
import { getErrorMessage } from '@/lib/errors';
import type { LoyaltyProgram } from '@/lib/api';

/** Form fields as typed; numbers are parsed on save. */
interface Draft {
  name: string;
  description: string;
  pointsPerDollar: string;
  pointsRedemptionRate: string;
  minPointsRedemption: string;
  tiers: Array<{ name: string; minPoints: string; multiplier: string }>;
}

const DEFAULT_DRAFT: Draft = {
  name: 'Rewards',
  description: '',
  pointsPerDollar: '1',
  pointsRedemptionRate: '100',
  minPointsRedemption: '100',
  tiers: [],
};

function toDraft(program: LoyaltyProgram | null): Draft {
  if (!program) return DEFAULT_DRAFT;
  return {
    name: program.name,
    description: program.description ?? '',
    pointsPerDollar: String(program.pointsPerDollar),
    pointsRedemptionRate: String(program.pointsRedemptionRate),
    minPointsRedemption: String(program.minPointsRedemption),
    tiers: program.tiers.map((t) => ({ name: t.name, minPoints: String(t.minPoints), multiplier: String(t.multiplier) })),
  };
}

const MODE_NOTE: Record<'off' | 'external', string> = {
  off: 'Loyalty is off. Turn on the Loyalty feature and choose a provider in Settings to earn and redeem points.',
  external:
    'Points live in another system. StewardPOS only stores each customer’s member id (on the customer form) and never earns or redeems points.',
};

export default function AdminLoyalty() {
  const state = useLoyaltyProgram();
  const save = useSaveLoyaltyProgram();
  const [draft, setDraft] = useState<Draft>(DEFAULT_DRAFT);
  const [message, setMessage] = useState<{ text: string; isError: boolean } | null>(null);

  useEffect(() => {
    if (state.data) setDraft(toDraft(state.data.program));
  }, [state.data]);

  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const setTier = (index: number, patch: Partial<Draft['tiers'][number]>) =>
    set({ tiers: draft.tiers.map((t, i) => (i === index ? { ...t, ...patch } : t)) });

  const onSave = async () => {
    setMessage(null);
    try {
      await save.mutateAsync({
        name: draft.name.trim(),
        description: draft.description.trim() || null,
        pointsPerDollar: Number(draft.pointsPerDollar),
        pointsRedemptionRate: Number(draft.pointsRedemptionRate),
        minPointsRedemption: Number(draft.minPointsRedemption),
        tiers: draft.tiers.map((t) => ({ name: t.name.trim(), minPoints: Number(t.minPoints), multiplier: Number(t.multiplier) })),
      });
      setMessage({ text: 'Program saved', isError: false });
    } catch (error: unknown) {
      setMessage({ text: getErrorMessage(error, 'The program could not be saved'), isError: true });
    }
  };

  const mode = state.data?.mode;
  const rate = Number(draft.pointsRedemptionRate);

  return (
    <AdminLayout>
      <div className="p-8">
        <h1 className="text-3xl font-bold text-foreground">Loyalty</h1>
        <p className="mb-6 text-muted-foreground">How customers earn points and what they are worth when spent.</p>

        {state.isLoading && <p className="text-muted-foreground">Loading</p>}
        {state.error && <p role="alert">{getErrorMessage(state.error, 'The program could not be loaded')}</p>}

        {mode && mode !== 'internal' && (
          <Card>
            <CardHeader>
              <CardTitle>{mode === 'off' ? 'Loyalty is off' : 'External loyalty'}</CardTitle>
              <CardDescription>{MODE_NOTE[mode]}</CardDescription>
            </CardHeader>
          </Card>
        )}

        {mode === 'internal' && (
          <Card>
            <CardContent className="space-y-4 pt-6">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="loyalty-name">Program name</Label>
                  <Input id="loyalty-name" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="loyalty-description">Description</Label>
                  <Input id="loyalty-description" value={draft.description} onChange={(e) => set({ description: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="loyalty-earn">Points earned per $1</Label>
                  <Input id="loyalty-earn" inputMode="decimal" value={draft.pointsPerDollar} onChange={(e) => set({ pointsPerDollar: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="loyalty-rate">Points worth $1 when spent</Label>
                  <Input id="loyalty-rate" inputMode="decimal" value={draft.pointsRedemptionRate} onChange={(e) => set({ pointsRedemptionRate: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="loyalty-min">Smallest redemption (points)</Label>
                  <Input id="loyalty-min" inputMode="numeric" value={draft.minPointsRedemption} onChange={(e) => set({ minPointsRedemption: e.target.value })} />
                </div>
              </div>
              {rate > 0 && <p className="text-sm text-muted-foreground">{draft.minPointsRedemption} points would take off ${(Number(draft.minPointsRedemption) / rate).toFixed(2)}.</p>}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold">Tiers</h2>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={draft.tiers.length >= 10}
                    onClick={() => set({ tiers: [...draft.tiers, { name: '', minPoints: '0', multiplier: '1' }] })}
                  >
                    Add tier
                  </Button>
                </div>
                <p className="text-sm text-muted-foreground">A tier is reached on lifetime points earned; its multiplier applies to the next sale.</p>
                {draft.tiers.map((tier, index) => (
                  <div key={index} className="flex items-end gap-2">
                    <div className="space-y-1">
                      <Label htmlFor={`tier-name-${index}`}>Tier name</Label>
                      <Input id={`tier-name-${index}`} value={tier.name} onChange={(e) => setTier(index, { name: e.target.value })} />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`tier-min-${index}`}>Lifetime points</Label>
                      <Input id={`tier-min-${index}`} inputMode="numeric" value={tier.minPoints} onChange={(e) => setTier(index, { minPoints: e.target.value })} />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor={`tier-mult-${index}`}>Multiplier</Label>
                      <Input id={`tier-mult-${index}`} inputMode="decimal" value={tier.multiplier} onChange={(e) => setTier(index, { multiplier: e.target.value })} />
                    </div>
                    <Button type="button" variant="ghost" onClick={() => set({ tiers: draft.tiers.filter((_, i) => i !== index) })} aria-label={`Remove tier ${index + 1}`}>
                      Remove
                    </Button>
                  </div>
                ))}
              </div>

              {message && (
                <p role={message.isError ? 'alert' : 'status'} className={message.isError ? 'text-destructive' : 'text-muted-foreground'}>
                  {message.text}
                </p>
              )}
              <Button onClick={onSave} disabled={save.isPending || !draft.name.trim()}>
                Save program
              </Button>
            </CardContent>
          </Card>
        )}
      </div>
    </AdminLayout>
  );
}
