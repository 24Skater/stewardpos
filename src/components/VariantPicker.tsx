import { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { calculateVariantPrice, optionTypes, variantOptions, type Product, type ProductVariant } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { ShoppingCart } from "lucide-react";

interface VariantPickerProps {
  product: Product;
  open: boolean;
  onClose: () => void;
  onAddToCart: (productId: string, variantId: string) => void;
}

type Selection = Record<string, string>;

const selectionOf = (v: ProductVariant): Selection =>
  Object.fromEntries(variantOptions(v).map((o) => [o.type, o.value]));

const agreement = (v: ProductVariant, sel: Selection) =>
  variantOptions(v).filter((o) => sel[o.type] === o.value).length;

export default function VariantPicker({ product, open, onClose, onAddToCart }: VariantPickerProps) {
  const [selected, setSelected] = useState<Selection>({});

  const types = optionTypes(product.variants);
  const enabled = product.variants.filter((v) => v.enabled);

  // Auto-add and close when there's no real choice or only one enabled in-stock variant
  useEffect(() => {
    if (!open) return;
    const enabledInStock = enabled.filter((v) => v.stock > 0);
    const noChoice = types.every((t) => t.values.length <= 1);
    if (enabledInStock.length === 1 || noChoice) {
      const first = enabledInStock[0] ?? enabled[0];
      if (first) {
        onAddToCart(product.id, first.id);
        onClose();
      }
    }
  }, [open, product.id]);

  // Default to the first in-stock variant so the Add button works straight away
  useEffect(() => {
    if (!open) return;
    const first = enabled.find((v) => v.stock > 0) ?? enabled[0];
    if (first) setSelected(selectionOf(first));
  }, [open, product.id]);

  const matchingVariant = enabled.find((v) => {
    const own = selectionOf(v);
    return types.every((t) => own[t.name] !== undefined && own[t.name] === selected[t.name]);
  });

  // Picking a value that no variant offers alongside the other current picks moves the
  // others to the closest variant that does have it.
  const choose = (type: string, value: string) => {
    const next = { ...selected, [type]: value };
    const exact = enabled.some((v) => types.every((t) => selectionOf(v)[t.name] === next[t.name]));
    if (exact) return setSelected(next);
    const candidates = enabled.filter((v) => selectionOf(v)[type] === value);
    const best = candidates.reduce<ProductVariant | undefined>(
      (a, b) => (!a || agreement(b, next) > agreement(a, next) ? b : a),
      undefined
    );
    setSelected(best ? selectionOf(best) : next);
  };

  const displayPrice = matchingVariant
    ? calculateVariantPrice(product.basePrice, matchingVariant)
    : product.basePrice;

  const canAdd = matchingVariant && matchingVariant.stock > 0;

  const handleAdd = () => {
    if (matchingVariant) {
      onAddToCart(product.id, matchingVariant.id);
      onClose();
    }
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="bg-card border-border max-w-md">
        <DialogHeader>
          <DialogTitle className="text-foreground text-xl">{product.name}</DialogTitle>
          <DialogDescription className="text-muted-foreground">Select options then add to cart.</DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* Price Display */}
          <div className="text-center">
            <p className="text-sm text-muted-foreground mb-1">Price</p>
            <p className="text-3xl font-bold text-primary">${displayPrice.toFixed(2)}</p>
          </div>

          {/* One group per option type, in sort order */}
          {types.map((type) => (
            <div key={type.name} className="space-y-2">
              <p className="text-sm font-medium text-foreground">{type.name}</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label={type.name}>
                {type.values.map((value) => (
                  <Button
                    key={value}
                    variant={selected[type.name] === value ? "default" : "outline"}
                    onClick={() => choose(type.name, value)}
                    className="min-w-[60px]"
                  >
                    {value}
                  </Button>
                ))}
              </div>
            </div>
          ))}

          {/* Stock Info */}
          {matchingVariant && (
            <div className="text-center">
              <Badge variant={matchingVariant.stock > 0 ? "default" : "destructive"}>
                {matchingVariant.stock > 0 ? `${matchingVariant.stock} in stock` : 'Out of stock'}
              </Badge>
            </div>
          )}

          {/* Add Button */}
          <Button
            onClick={handleAdd}
            disabled={!canAdd}
            className="w-full bg-primary hover:bg-primary/90 text-primary-foreground"
            size="lg"
          >
            <ShoppingCart className="w-4 h-4 mr-2" />
            Add to Cart
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
