import { Loader2 } from "lucide-react";
import QuickKeyGrid from "@/components/QuickKeyGrid";
import { useEffectiveQuickKeys } from "@/hooks/queries";
import type { Product } from "@/lib/api";

interface QuickKeyPanelProps {
  products: Product[];
  openPriceAllowed: boolean;
  onSelect: (product: Product) => void;
}

/** Loads the calling register's grid only once the cashier opens the tab. */
export default function QuickKeyPanel(props: QuickKeyPanelProps) {
  const { data, isPending, isError } = useEffectiveQuickKeys();

  if (isPending) return <Loader2 className="mx-auto mt-8 h-6 w-6 animate-spin text-muted-foreground" aria-label="Loading quick keys" />;
  if (isError) return <p className="py-8 text-center text-sm text-destructive">Quick keys could not be loaded.</p>;
  return <QuickKeyGrid keys={data} {...props} />;
}
