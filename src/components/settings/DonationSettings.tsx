import { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { StoreConfig } from '@/lib/api';
import { DEFAULT_DONATION_MAX_CENTS, DEFAULT_DONATION_PRESETS_CENTS } from '@/lib/donation';

const MAX_PRESETS = 8;
const NOTE_MAX = 300;
const LABEL_MAX = 40;

interface DonationSettingsProps {
  config: StoreConfig | undefined;
  onChange: (patch: Partial<StoreConfig>) => void;
}

const dollars = (cents: number) => (cents / 100).toFixed(2).replace(/\.00$/, '');

/** "1, 5, 10.50" to cents, or null when any entry is not a positive amount or there are too many. */
export function parsePresets(text: string): number[] | null {
  const parts = text.split(',').map((part) => part.trim()).filter(Boolean);
  const cents = parts.map((part) => (/^\d+(\.\d{1,2})?$/.test(part) ? Math.round(parseFloat(part) * 100) : 0));
  return parts.length <= MAX_PRESETS && cents.every((c) => c >= 1) ? cents : null;
}

/** The donation line's amounts, cap, receipt label and note. The server validates all of it again. */
export default function DonationSettings({ config, onChange }: DonationSettingsProps) {
  const [presetsText, setPresetsText] = useState((config?.donationPresetsCents ?? DEFAULT_DONATION_PRESETS_CENTS).map(dollars).join(', '));
  const presetsOk = parsePresets(presetsText) !== null;
  const maxCents = config?.donationMaxCents ?? DEFAULT_DONATION_MAX_CENTS;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Donations</CardTitle>
        <CardDescription>
          A donation is added at the register as its own line. It is not taxed or discounted and is not counted as a sale.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="donation-presets">Preset amounts ($, separated by commas)</Label>
          <Input
            id="donation-presets"
            value={presetsText}
            aria-invalid={!presetsOk}
            onChange={(e) => {
              setPresetsText(e.target.value);
              const parsed = parsePresets(e.target.value);
              if (parsed) onChange({ donationPresetsCents: parsed });
            }}
          />
          {!presetsOk && <p className="text-sm text-destructive">Enter up to {MAX_PRESETS} amounts, each at least $0.01.</p>}
        </div>
        <div className="space-y-2">
          <Label htmlFor="donation-max">Most one donation may be ($)</Label>
          <Input
            id="donation-max"
            type="number"
            min={0.01}
            step={0.01}
            value={maxCents / 100}
            onChange={(e) => {
              const cents = Math.round((parseFloat(e.target.value) || 0) * 100);
              if (cents >= 1) onChange({ donationMaxCents: cents });
            }}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="donation-label">Receipt label</Label>
          <Input
            id="donation-label"
            maxLength={LABEL_MAX}
            value={config?.donationLabel ?? 'Donation'}
            onChange={(e) => onChange({ donationLabel: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="donation-note">Receipt note (optional)</Label>
          <Textarea
            id="donation-note"
            maxLength={NOTE_MAX}
            value={config?.donationReceiptNote ?? ''}
            onChange={(e) => onChange({ donationReceiptNote: e.target.value || null })}
          />
          <p className="text-sm text-muted-foreground">
            Printed under the totals when a sale has a donation, exactly as you write it. The app adds no tax wording; check your local rules.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
