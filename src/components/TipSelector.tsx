import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { tipDollarsFor, type TipRequest } from "@/lib/tips";

interface TipSelectorProps {
  presetsBps: number[];
  allowCustom: boolean;
  /** Pre-tax, post-discount dollars: what presets are a percentage of. */
  baseDollars: number;
  value: TipRequest | null;
  onChange: (tip: TipRequest | null) => void;
}

const percentLabel = (bps: number) => `${bps / 100}%`;

/** The tip step shown before tender; "No tip" is always available. */
export default function TipSelector({ presetsBps, allowCustom, baseDollars, value, onChange }: TipSelectorProps) {
  const [custom, setCustom] = useState("");
  const isPreset = (bps: number) => value !== null && "presetBps" in value && value.presetBps === bps;

  const handleCustom = (raw: string) => {
    setCustom(raw);
    const cents = Math.round(parseFloat(raw) * 100);
    onChange(Number.isFinite(cents) && cents > 0 ? { amountCents: cents } : null);
  };

  return (
    <div className="border-t pt-4" data-testid="tip-selector">
      <Label className="text-sm font-medium mb-3 block">Tip</Label>
      <div className="grid grid-cols-4 gap-2">
        <Button
          type="button"
          variant={value === null ? "default" : "outline"}
          aria-pressed={value === null}
          onClick={() => {
            setCustom("");
            onChange(null);
          }}
        >
          No tip
        </Button>
        {presetsBps.map((bps) => (
          <Button
            key={bps}
            type="button"
            variant={isPreset(bps) ? "default" : "outline"}
            aria-pressed={isPreset(bps)}
            onClick={() => {
              setCustom("");
              onChange({ presetBps: bps });
            }}
          >
            <span className="flex flex-col leading-tight">
              <span>{percentLabel(bps)}</span>
              <span className="text-xs opacity-70">${tipDollarsFor({ presetBps: bps }, baseDollars).toFixed(2)}</span>
            </span>
          </Button>
        ))}
      </div>
      {allowCustom && (
        <div className="mt-3 flex items-center gap-2">
          <Label htmlFor="tip-custom" className="text-sm text-muted-foreground">
            Custom tip
          </Label>
          <Input
            id="tip-custom"
            type="number"
            inputMode="decimal"
            min="0"
            step="0.01"
            placeholder="0.00"
            value={custom}
            onChange={(e) => handleCustom(e.target.value)}
            className="bg-background border-border w-32"
          />
        </div>
      )}
    </div>
  );
}
