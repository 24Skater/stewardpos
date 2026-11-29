import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ShoppingCart } from "lucide-react";
import type { OrderItemModifier, ProductModifierGroup } from "@/lib/api";

/** Matches `NOTES_MAX` on the server. */
export const NOTE_MAX_LENGTH = 200;

export interface ModifierSelection {
  modifierOptionIds: string[];
  modifiers: OrderItemModifier[];
  notes?: string;
}

interface ModifierPickerProps {
  productName: string;
  groups: ProductModifierGroup[];
  open: boolean;
  onClose: () => void;
  onConfirm: (selection: ModifierSelection) => void;
}

/** A required group needs a choice even when its minimum is 0, as the server enforces. */
const neededOf = (g: ProductModifierGroup) => Math.max(g.minSelections, g.isRequired ? 1 : 0);

function hint(g: ProductModifierGroup): string {
  const need = neededOf(g);
  if (g.maxSelections === 1) return need > 0 ? "Required, choose 1" : "Choose up to 1";
  const max = g.maxSelections == null ? "" : ` up to ${g.maxSelections}`;
  return need > 0 ? `Required, choose at least ${need}${max}` : `Optional${max}`;
}

function defaultsOf(groups: ProductModifierGroup[]): string[] {
  return groups.flatMap((g) =>
    g.options.filter((o) => o.isDefault && !o.soldOut).slice(0, g.maxSelections ?? undefined).map((o) => o.id)
  );
}

export default function ModifierPicker({ productName, groups, open, onClose, onConfirm }: ModifierPickerProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const [notes, setNotes] = useState("");

  useEffect(() => {
    if (!open) return;
    setSelected(defaultsOf(groups));
    setNotes("");
  }, [open, groups]);

  const countIn = (g: ProductModifierGroup) => g.options.filter((o) => selected.includes(o.id)).length;
  const isFull = (g: ProductModifierGroup) => g.maxSelections != null && countIn(g) >= g.maxSelections;
  const isMissing = (g: ProductModifierGroup) => countIn(g) < neededOf(g);
  const canAdd = groups.every((g) => !isMissing(g));

  const toggle = (g: ProductModifierGroup, optionId: string) => {
    if (selected.includes(optionId)) {
      setSelected(selected.filter((id) => id !== optionId));
    } else if (g.maxSelections === 1) {
      // Single choice: picking another swaps rather than blocking.
      const siblings = g.options.map((o) => o.id);
      setSelected([...selected.filter((id) => !siblings.includes(id)), optionId]);
    } else if (!isFull(g)) {
      setSelected([...selected, optionId]);
    }
  };

  const handleAdd = () => {
    if (!canAdd) return;
    const chosen = groups.flatMap((g) => g.options).filter((o) => selected.includes(o.id));
    const note = notes.trim();
    onConfirm({
      modifierOptionIds: chosen.map((o) => o.id),
      modifiers: chosen.map((o) => ({ optionId: o.id, name: o.name, priceDelta: o.priceDelta })),
      ...(note ? { notes: note } : {}),
    });
    onClose();
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="bg-card border-border max-w-md max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-foreground text-xl">{productName}</DialogTitle>
          <DialogDescription className="text-muted-foreground">Choose options, then add to cart.</DialogDescription>
        </DialogHeader>

        <div className="space-y-5 py-2">
          {groups.map((g) => (
            <div key={g.groupId} className="space-y-2" role="group" aria-label={g.name}>
              <div className="flex items-baseline justify-between">
                <p className="text-sm font-medium text-foreground">{g.name}</p>
                <p className={`text-xs ${isMissing(g) ? "text-destructive" : "text-muted-foreground"}`}>{hint(g)}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                {g.options.map((o) => {
                  const on = selected.includes(o.id);
                  const price = o.priceDelta === 0 ? "" : ` ${o.priceDelta > 0 ? "+" : "-"}$${Math.abs(o.priceDelta).toFixed(2)}`;
                  return (
                    <Button
                      key={o.id}
                      type="button"
                      variant={on ? "default" : "outline"}
                      aria-pressed={on}
                      disabled={o.soldOut || (!on && g.maxSelections !== 1 && isFull(g))}
                      onClick={() => toggle(g, o.id)}
                    >
                      {o.name}{price}{o.soldOut ? " (sold out)" : ""}
                    </Button>
                  );
                })}
              </div>
            </div>
          ))}

          <div className="space-y-2">
            <label htmlFor="modifier-note" className="text-sm font-medium text-foreground">Note</label>
            <Textarea
              id="modifier-note"
              value={notes}
              maxLength={NOTE_MAX_LENGTH}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Special instructions"
            />
          </div>

          <Button onClick={handleAdd} disabled={!canAdd} className="w-full" size="lg">
            <ShoppingCart className="w-4 h-4 mr-2" aria-hidden="true" />
            Add to Cart
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
