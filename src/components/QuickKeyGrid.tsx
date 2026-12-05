import { Button } from "@/components/ui/button";
import type { Product, QuickKey } from "@/lib/api";
import { formatCents } from "@/lib/open-price";

interface QuickKeyGridProps {
  keys: QuickKey[];
  products: Product[];
  /** Open-price tiles are left off unless this register may ring them. */
  openPriceAllowed: boolean;
  onSelect: (product: Product) => void;
}

/** The favorites grid: tiles in saved order, skipping products that no longer exist or cannot be sold here. */
export default function QuickKeyGrid({ keys, products, openPriceAllowed, onSelect }: QuickKeyGridProps) {
  const byId = new Map(products.map((product) => [product.id, product]));
  const tiles = [...keys]
    .sort((a, b) => a.position - b.position)
    .flatMap((key) => {
      const product = byId.get(key.productId);
      return product && (openPriceAllowed || !product.openPrice) ? [product] : [];
    });

  if (tiles.length === 0) {
    return <p className="py-8 text-center text-sm text-muted-foreground">No quick keys yet. An admin can set them up.</p>;
  }

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" data-testid="quick-key-grid">
      {tiles.map((product) => (
        <Button key={product.id} type="button" variant="outline" className="h-20 flex-col" onClick={() => onSelect(product)}>
          <span className="font-semibold">{product.name}</span>
          <span className="text-xs text-muted-foreground">{product.openPrice ? "Enter price" : formatCents(Math.round(product.basePrice * 100))}</span>
        </Button>
      ))}
    </div>
  );
}
