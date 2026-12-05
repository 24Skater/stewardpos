import { useState, useEffect } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { getErrorMessage } from '@/lib/errors';
import {
  ordersApi,
  returnsApi,
  type Order,
  type OrderItem,
  type RefundMethod,
  type ReturnReasonCode,
} from '@/lib/api';
import { Search, Receipt, RotateCcw, DollarSign, CreditCard, Wallet, Gift, AlertTriangle, CheckCircle2, Clock, ChevronRight } from 'lucide-react';
import { format } from 'date-fns';

interface ReturnItem extends OrderItem {
  returnQuantity: number;
  alreadyReturned: number;
  selected: boolean;
}

interface QuickReturnDialogProps {
  open: boolean;
  onClose: () => void;
  onComplete: () => void;
}

const APPROVAL_THRESHOLD = 250; // Approval needed for refunds over this amount

const reasonCodes = [
  { value: 'not_needed', label: 'No Longer Needed' },
  { value: 'wrong_item', label: 'Wrong Item' },
  { value: 'defective', label: 'Defective/Broken' },
  { value: 'damaged', label: 'Damaged' },
  { value: 'other', label: 'Other' },
];

const refundMethods = [
  { value: 'cash', label: 'Cash', icon: DollarSign },
  { value: 'card', label: 'Card', icon: CreditCard },
  { value: 'store_credit', label: 'Store Credit', icon: Wallet },
];

/** Offered only when the sale was (partly) paid by gift card; the server puts it back on those cards. */
const giftCardRefundMethod = { value: 'gift_card', label: 'Gift Card', icon: Gift };

/** A line item on a previous return against this order. */
interface ExistingReturnItem {
  originalOrderItemId?: string;
  returnQuantity: number;
}

/** A return already recorded against the order being looked up. */
interface ExistingReturn {
  id: string;
  items?: ExistingReturnItem[];
}

export default function QuickReturnDialog({ open, onClose, onComplete }: QuickReturnDialogProps) {
  const { toast } = useToast();
  
  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [order, setOrder] = useState<Order | null>(null);
  const [existingReturns, setExistingReturns] = useState<ExistingReturn[]>([]);
  
  // Recent orders state
  const [recentOrders, setRecentOrders] = useState<Order[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(false);
  const [searchTab, setSearchTab] = useState<'recent' | 'search'>('recent');
  
  // Return state
  const [returnItems, setReturnItems] = useState<ReturnItem[]>([]);
  const [reasonCode, setReasonCode] = useState<ReturnReasonCode>('not_needed');
  const [reasonDetails, setReasonDetails] = useState('');
  const [refundMethod, setRefundMethod] = useState<RefundMethod>('cash');
  const paidWithGiftCard = order?.payments?.some((p) => p.method === 'gift_card') === true;
  const [processing, setProcessing] = useState(false);
  
  // Step state
  const [step, setStep] = useState<'search' | 'select' | 'confirm'>('search');

  useEffect(() => {
    if (open) {
      loadRecentOrders();
    } else {
      resetDialog();
    }
  }, [open]);

  const loadRecentOrders = async () => {
    setLoadingRecent(true);
    try {
      const response = await ordersApi.list();
      // Sort by date and take last 10
      const sorted = response
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 10);
      setRecentOrders(sorted);
    } catch (error) {
      console.error('Failed to load recent orders:', error);
    } finally {
      setLoadingRecent(false);
    }
  };

  const resetDialog = () => {
    setSearchQuery('');
    setOrder(null);
    setReturnItems([]);
    setReasonCode('not_needed');
    setReasonDetails('');
    setRefundMethod('cash');
    setStep('search');
    setExistingReturns([]);
  };

  const selectOrder = async (orderId: string) => {
    setSearching(true);
    try {
      // Get full order details with items
      const orderResponse = await ordersApi.get(orderId);
      setOrder(orderResponse);
      
      // Check for existing returns on this order
      const returnsResponse = (await returnsApi.listByOrder(orderId)) as unknown as ExistingReturn[];
      setExistingReturns(returnsResponse);
      
      // Calculate already returned quantities
      const alreadyReturnedMap: Record<string, number> = {};
      for (const ret of returnsResponse) {
        if (ret.items) {
          for (const item of ret.items) {
            if (!item.originalOrderItemId) continue;
            alreadyReturnedMap[item.originalOrderItemId] =
              (alreadyReturnedMap[item.originalOrderItemId] || 0) + item.returnQuantity;
          }
        }
      }
      
      // Set up return items
      setReturnItems(orderResponse.items.map(item => {
        const alreadyReturned = alreadyReturnedMap[item.id] || 0;
        return {
          ...item,
          returnQuantity: Math.max(0, item.quantity - alreadyReturned),
          alreadyReturned,
          selected: false,
        };
      }));
      
      setStep('select');
    } catch (error: unknown) {
      toast({ title: 'Failed to load order', description: (error as Error).message, variant: 'destructive' });
    } finally {
      setSearching(false);
    }
  };

  const searchOrder = async () => {
    if (!searchQuery.trim()) return;
    
    setSearching(true);
    try {
      // Try to find by order ID (partial match)
      const response = await ordersApi.list();
      
      // Search by ID (first 8 chars typically shown on receipt)
      const foundOrder = response.find(o => 
        o.id.toLowerCase().includes(searchQuery.toLowerCase()) ||
        o.id.slice(0, 8).toLowerCase() === searchQuery.toLowerCase()
      );
      
      if (foundOrder) {
        await selectOrder(foundOrder.id);
      } else {
        toast({ title: 'Order not found', description: 'Please check the receipt number', variant: 'destructive' });
      }
    } catch (error: unknown) {
      toast({ title: 'Search failed', description: (error as Error).message, variant: 'destructive' });
    } finally {
      setSearching(false);
    }
  };

  const toggleItemSelection = (index: number) => {
    setReturnItems(items => items.map((item, i) => 
      i === index ? { ...item, selected: !item.selected } : item
    ));
  };

  const updateReturnQuantity = (index: number, qty: number) => {
    setReturnItems(items => items.map((item, i) => {
      if (i !== index) return item;
      const maxQty = item.quantity - item.alreadyReturned;
      return { ...item, returnQuantity: Math.min(Math.max(0, qty), maxQty) };
    }));
  };

  const getSelectedItems = () => returnItems.filter(item => item.selected && item.returnQuantity > 0);

  const calculateRefundTotal = () => {
    return getSelectedItems().reduce((sum, item) => sum + (item.unitPrice * item.returnQuantity), 0);
  };

  // Mirrors the server's pricing (returnPricing.ts): the order's tax apportioned
  // by share of its subtotal. The server's figure is what is actually refunded.
  const estimateTax = (subtotal: number) =>
    order && order.subtotal > 0 ? Math.round(((order.taxTotal ?? 0) * subtotal * 100) / order.subtotal) / 100 : 0;

  const estimateRefundTotal = () => {
    const subtotal = calculateRefundTotal();
    return subtotal + estimateTax(subtotal);
  };

  const needsApproval = () => {
    return refundMethod === 'cash' && estimateRefundTotal() > APPROVAL_THRESHOLD;
  };

  const processReturn = async () => {
    const selectedItems = getSelectedItems();
    if (selectedItems.length === 0) {
      toast({ title: 'No items selected', variant: 'destructive' });
      return;
    }

    setProcessing(true);
    // Set once the return exists, so the catch can tell "nothing happened" from
    // "the return is recorded but the money did not move".
    let createdReturnId: string | null = null;
    try {
      const subtotal = calculateRefundTotal();
      const taxTotal = estimateTax(subtotal);
      const estimatedTotal = subtotal + taxTotal;

      // Create return
      const returnData = {
        originalOrderId: order!.id,
        returnType: 'return' as const,
        customerEmail: order!.customerEmail || undefined,
        customerPhone: order!.customerPhone || undefined,
        items: selectedItems.map(item => ({
          originalOrderItemId: item.id,
          productId: item.productId,
          variantId: item.variantId || undefined,
          nameSnapshot: item.nameSnapshot,
          size: item.size || undefined,
          color: item.color || undefined,
          originalQuantity: item.quantity,
          returnQuantity: item.returnQuantity,
          unitPrice: item.unitPrice,
          lineTotal: item.unitPrice * item.returnQuantity,
          condition: 'good' as const,
        })),
        subtotal,
        taxTotal,
        total: estimatedTotal,
        refundMethod,
        reasonCode,
        reasonDetails: reasonDetails || undefined,
        restockItems: true,
        restockingFee: 0,
      };

      const createResponse = await returnsApi.create(returnData);

      const returnId = createResponse.id;
      createdReturnId = returnId;
      // The server reprices the return (tax included); refund and gate on its figure.
      const total = Number(createResponse.total ?? estimatedTotal);

      // Auto-approve if under threshold for cash, or any amount for card/store credit
      const shouldAutoApprove = refundMethod !== 'cash' || total <= APPROVAL_THRESHOLD;

      if (shouldAutoApprove) {
        // Approve the return
        await returnsApi.setStatus(returnId, 'approved');
        
        // Process the refund immediately
        await returnsApi.processRefund(returnId, { refundMethod, amount: total });

        // Restock items
        await returnsApi.restock(returnId);

        toast({
          title: 'Return processed!',
          description: `Refund of $${total.toFixed(2)} via ${refundMethod}`,
        });
      } else {
        // Needs manager approval
        toast({
          title: 'Return created - Needs approval',
          description: `Returns over $${APPROVAL_THRESHOLD} require manager approval`,
          variant: 'default',
        });
      }

      onComplete();
      onClose();
    } catch (error: unknown) {
      // A card refund can be declined by the processor, and that happens after
      // the return has already been created and approved. Saying "failed to
      // process return" there would send the clerk back to raise a second one
      // for goods that are already recorded as coming back.
      toast({
        title: createdReturnId ? 'Return saved, but the refund did not go through' : 'Failed to process return',
        description: createdReturnId
          ? `${getErrorMessage(error)} Settle it from Returns in the admin area.`
          : getErrorMessage(error),
        variant: 'destructive',
      });
    } finally {
      setProcessing(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <RotateCcw className="w-5 h-5" />
            Quick Return
          </DialogTitle>
          <DialogDescription>
            {step === 'search' && 'Enter the receipt number or order ID to start a return'}
            {step === 'select' && 'Select items to return'}
            {step === 'confirm' && 'Confirm return details'}
          </DialogDescription>
        </DialogHeader>

        {/* Step 1: Search */}
        {step === 'search' && (
          <div className="space-y-4 py-4">
            <Tabs value={searchTab} onValueChange={(v) => setSearchTab(v as 'recent' | 'search')}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="recent">
                  <Clock className="w-4 h-4 mr-2" />
                  Recent Receipts
                </TabsTrigger>
                <TabsTrigger value="search">
                  <Search className="w-4 h-4 mr-2" />
                  Search
                </TabsTrigger>
              </TabsList>

              {/* Recent Orders Tab */}
              <TabsContent value="recent" className="mt-4">
                {loadingRecent ? (
                  <div className="text-center py-8 text-muted-foreground">Loading recent orders...</div>
                ) : recentOrders.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground">No recent orders found</div>
                ) : (
                  <div className="space-y-2 max-h-[400px] overflow-y-auto">
                    {recentOrders.map((recentOrder) => (
                      <button
                        key={recentOrder.id}
                        onClick={() => selectOrder(recentOrder.id)}
                        disabled={searching}
                        className="w-full flex items-center justify-between p-3 rounded-lg border border-border hover:border-primary hover:bg-primary/5 transition-colors text-left"
                      >
                        <div className="flex items-center gap-3">
                          <div className="p-2 bg-secondary rounded-lg">
                            <Receipt className="w-4 h-4 text-muted-foreground" />
                          </div>
                          <div>
                            <p className="font-mono font-medium">#{recentOrder.id.slice(0, 8).toUpperCase()}</p>
                            <p className="text-sm text-muted-foreground">
                              {format(recentOrder.createdAt, 'MMM d, h:mm a')}
                              {recentOrder.customerEmail && ` • ${recentOrder.customerEmail}`}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="text-right">
                            <p className="font-bold">${recentOrder.total.toFixed(2)}</p>
                            <Badge variant="outline" className="text-xs">{recentOrder.paymentMethod}</Badge>
                          </div>
                          <ChevronRight className="w-4 h-4 text-muted-foreground" />
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </TabsContent>

              {/* Manual Search Tab */}
              <TabsContent value="search" className="mt-4 space-y-4">
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground" />
                    <Input
                      placeholder="Enter receipt # or order ID (e.g., FCE60F0E)"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value.toUpperCase())}
                      onKeyDown={(e) => e.key === 'Enter' && searchOrder()}
                      className="pl-9"
                    />
                  </div>
                  <Button onClick={searchOrder} disabled={searching || !searchQuery.trim()}>
                    {searching ? 'Searching...' : 'Find'}
                  </Button>
                </div>
                <p className="text-sm text-muted-foreground">
                  Enter the first 8 characters of the order ID shown on the receipt
                </p>
              </TabsContent>
            </Tabs>
          </div>
        )}

        {/* Step 2: Select Items */}
        {step === 'select' && order && (
          <div className="space-y-4 py-4">
            {/* Order Info */}
            <div className="bg-secondary/30 p-3 rounded-lg flex justify-between items-center">
              <div>
                <p className="font-medium">Order #{order.id.slice(0, 8).toUpperCase()}</p>
                <p className="text-sm text-muted-foreground">
                  {format(order.createdAt, 'MMM d, yyyy h:mm a')} • {order.paymentMethod}
                </p>
              </div>
              <div className="text-right">
                <p className="font-bold">${order.total.toFixed(2)}</p>
                {existingReturns.length > 0 && (
                  <Badge variant="outline" className="text-xs">
                    {existingReturns.length} previous return(s)
                  </Badge>
                )}
              </div>
            </div>

            {/* Items */}
            <div className="space-y-2">
              <Label>Select items to return:</Label>
              {returnItems.map((item, index) => {
                const canReturn = item.quantity - item.alreadyReturned > 0;
                return (
                  <div 
                    key={item.id} 
                    className={`flex items-center gap-3 p-3 rounded-lg border ${item.selected ? 'border-primary bg-primary/5' : 'border-border'} ${!canReturn ? 'opacity-50' : ''}`}
                  >
                    <Checkbox
                      checked={item.selected}
                      onCheckedChange={() => toggleItemSelection(index)}
                      disabled={!canReturn}
                    />
                    <div className="flex-1">
                      <p className="font-medium">{item.nameSnapshot}</p>
                      <p className="text-sm text-muted-foreground">
                        ${item.unitPrice.toFixed(2)} each
                        {item.size && ` • ${item.size}`}
                        {item.color && ` • ${item.color}`}
                      </p>
                      {item.alreadyReturned > 0 && (
                        <p className="text-xs text-orange-600">{item.alreadyReturned} already returned</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm text-muted-foreground">Qty:</span>
                      <Input
                        type="number"
                        min={0}
                        max={item.quantity - item.alreadyReturned}
                        value={item.returnQuantity}
                        onChange={(e) => updateReturnQuantity(index, parseInt(e.target.value) || 0)}
                        className="w-16 text-center"
                        disabled={!item.selected || !canReturn}
                      />
                      <span className="text-sm text-muted-foreground">/ {item.quantity - item.alreadyReturned}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Reason */}
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Reason for Return</Label>
                <Select value={reasonCode} onValueChange={(v) => setReasonCode(v as ReturnReasonCode)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {reasonCodes.map(r => (
                      <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Refund Method</Label>
                <Select value={refundMethod} onValueChange={(v) => setRefundMethod(v as RefundMethod)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[...refundMethods, ...(paidWithGiftCard ? [giftCardRefundMethod] : [])].map(r => (
                      <SelectItem key={r.value} value={r.value}>
                        <div className="flex items-center gap-2">
                          <r.icon className="w-4 h-4" />
                          {r.label}
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Notes */}
            <div className="space-y-2">
              <Label>Additional Notes (Optional)</Label>
              <Textarea
                placeholder="Any additional details..."
                value={reasonDetails}
                onChange={(e) => setReasonDetails(e.target.value)}
                rows={2}
              />
            </div>

            {/* Refund Summary */}
            <div className="bg-secondary/30 p-4 rounded-lg space-y-2">
              <div className="flex justify-between">
                <span>Items to return:</span>
                <span>{getSelectedItems().length} item(s)</span>
              </div>
              <div className="flex justify-between text-lg font-bold">
                <span>Refund Total:</span>
                <span className="text-green-600">${estimateRefundTotal().toFixed(2)}</span>
              </div>
              {needsApproval() && (
                <div className="flex items-center gap-2 text-amber-600 text-sm mt-2">
                  <AlertTriangle className="w-4 h-4" />
                  Cash refunds over ${APPROVAL_THRESHOLD} require manager approval
                </div>
              )}
              {!needsApproval() && getSelectedItems().length > 0 && (
                <div className="flex items-center gap-2 text-green-600 text-sm mt-2">
                  <CheckCircle2 className="w-4 h-4" />
                  Will be processed immediately
                </div>
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          {step === 'search' && (
            <Button variant="outline" onClick={onClose}>Cancel</Button>
          )}
          {step === 'select' && (
            <>
              <Button variant="outline" onClick={() => setStep('search')}>
                Back
              </Button>
              <Button 
                onClick={processReturn} 
                disabled={getSelectedItems().length === 0 || processing}
                className="bg-orange-600 hover:bg-orange-700"
              >
                {processing ? 'Processing...' : needsApproval() ? 'Submit for Approval' : `Refund $${estimateRefundTotal().toFixed(2)}`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

