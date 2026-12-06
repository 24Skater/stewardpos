import { useState, useEffect, useRef } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";
import { adminApi, receiptsApi } from '@/lib/api';
import type { OrderItemModifier } from '@/lib/api';
import { Mail, MessageSquare, Printer } from "lucide-react";
import PhoneInput from '@/components/PhoneInput';
import { phoneDigits } from '@/lib/phone';
import Barcode from '@/components/Barcode';
import { printReceipt } from '@/lib/print-receipt';

interface ReceiptSettings {
  storeName?: string;
  storePhone?: string;
  storeEmail?: string;
  storeAddress?: string;
  storeCity?: string;
  storeState?: string;
  storeZip?: string;
  storeNumber?: string;
  receiptLogoUrl?: string;
  receiptHeaderText?: string;
  receiptFooterText?: string;
  receiptShowLogo?: boolean;
  receiptShowBarcode?: boolean;
  /** `providers.sms` is a provider name or `{ provider }`; absent or 'off' means texting is not set up. */
  providers?: { sms?: string | { provider?: string } };
}

function smsIsSetUp(settings: ReceiptSettings): boolean {
  const entry = settings.providers?.sms;
  const provider = typeof entry === 'string' ? entry : entry?.provider;
  return Boolean(provider) && provider !== 'off';
}

interface CartItem {
  id: string;
  name: string;
  price: number;
  quantity: number;
  size?: string;
  color?: string;
  notes?: string;
  modifiers?: OrderItemModifier[];
}

interface ReceiptDialogProps {
  open: boolean;
  onClose: () => void;
  orderId: string;
  total: number;
  subtotal?: number;
  tax?: number;
  tip?: number;
  discount?: number;
  paymentMethod?: string;
  /** Confirmation or check numbers recorded against the shop's own payment types. */
  paymentReferences?: Array<{ name: string; reference: string }>;
  authCode?: string;
  items?: CartItem[];
  /** The sale's customer phone, to prefill the Text box. */
  customerPhone?: string;
}

export default function ReceiptDialog({
  open,
  onClose,
  orderId,
  total,
  subtotal = 0,
  tax = 0,
  tip = 0,
  discount = 0,
  paymentMethod = 'cash',
  paymentReferences = [],
  authCode,
  items = [],
  customerPhone = ""
}: ReceiptDialogProps) {
  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [phone, setPhone] = useState(phoneDigits(customerPhone));
  const [texting, setTexting] = useState(false);
  const [settings, setSettings] = useState<ReceiptSettings>({});
  const { toast } = useToast();
  const receiptRef = useRef<HTMLDivElement>(null);

  // A new sale gets its own customer's number, not the last one typed.
  useEffect(() => {
    setPhone(phoneDigits(customerPhone));
  }, [orderId, customerPhone]);

  useEffect(() => {
    if (open) {
      loadSettings();
    }
  }, [open]);

  const loadSettings = async () => {
    try {
      const res = (await adminApi.settings.get()) as unknown as ReceiptSettings;
      setSettings(res);
    } catch (error) {
      // Use default empty settings
      console.error('Failed to load receipt settings:', error);
    }
  };

  const handleSendEmail = async () => {
    if (!email) {
      toast({ title: "Email required", variant: "destructive" });
      return;
    }
    setSending(true);
    try {
      const { status } = await receiptsApi.resend(orderId, email);
      if (status === 'sent') {
        toast({ title: "Email sent!", description: `Receipt sent to ${email}` });
        onClose();
      } else {
        toast({ title: "Not sent", description: "Email is not set up, so nothing was sent", variant: "destructive" });
      }
    } catch (error) {
      toast({
        title: "Email failed",
        description: error instanceof Error ? error.message : "The receipt could not be sent",
        variant: "destructive",
      });
    } finally {
      setSending(false);
    }
  };

  const handleText = async () => {
    setTexting(true);
    try {
      const { status, detail } = await receiptsApi.text(orderId, phone);
      if (status === 'sent') {
        toast({ title: "Text sent" });
      } else {
        toast({ title: status === 'suppressed' ? "Not sent" : "Text failed", description: detail, variant: "destructive" });
      }
    } catch (error) {
      toast({
        title: "Text failed",
        description: error instanceof Error ? error.message : "The receipt could not be texted",
        variant: "destructive",
      });
    } finally {
      setTexting(false);
    }
  };

  const handlePrint = () => {
    const printContent = receiptRef.current;
    if (!printContent) return;
    if (!printReceipt(printContent, `Receipt - ${orderId}`)) {
      toast({ title: "Unable to open print window", variant: "destructive" });
    }
  };

  const formatAddress = () => {
    const parts = [];
    if (settings.storeAddress) parts.push(settings.storeAddress);
    
    const cityStateZip = [
      settings.storeCity,
      settings.storeState,
      settings.storeZip
    ].filter(Boolean).join(settings.storeCity && settings.storeState ? ', ' : ' ');
    
    if (cityStateZip) parts.push(cityStateZip);
    return parts;
  };

  const currentDate = new Date().toLocaleString();

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="bg-card border-border max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-foreground">Receipt</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Order {orderId.slice(0, 8).toUpperCase()} • Total: ${total.toFixed(2)}
          </DialogDescription>
        </DialogHeader>

        {/* Receipt Preview */}
        <div className="bg-white text-black p-6 rounded-lg border font-mono text-sm" ref={receiptRef}>
          {/* Header with Logo */}
          <div className="header text-center mb-4">
            {settings.receiptShowLogo !== false && settings.receiptLogoUrl && (
              <img 
                src={settings.receiptLogoUrl} 
                alt="Store Logo" 
                className="logo max-h-16 mx-auto mb-2"
                onError={(e) => {
                  (e.target as HTMLImageElement).style.display = 'none';
                }}
              />
            )}
            <p className="store-name font-bold text-lg">{settings.storeName || 'Store Name'}</p>
            {settings.storeNumber && (
              <p className="store-info text-xs">Store #{settings.storeNumber}</p>
            )}
            {formatAddress().map((line, i) => (
              <p key={i} className="store-info text-xs">{line}</p>
            ))}
            {settings.storePhone && (
              <p className="store-info text-xs">Tel: {settings.storePhone}</p>
            )}
          </div>

          {/* Header Text */}
          {settings.receiptHeaderText && (
            <div className="header-text text-center text-xs italic mb-4">
              {settings.receiptHeaderText}
            </div>
          )}

          <Separator className="separator my-3 border-dashed" />

          {/* Items */}
          <div className="space-y-2">
            {items.length > 0 ? items.map((item, idx) => (
              <div key={idx}>
                <div className="item flex justify-between">
                  <span>{item.name}{item.quantity > 1 ? ` x${item.quantity}` : ''}</span>
                  <span>${(item.price * item.quantity).toFixed(2)}</span>
                </div>
                {(item.size || item.color) && (
                  <p className="item-details text-xs text-gray-500 ml-2">
                    {[item.size, item.color].filter(Boolean).join(' / ')}
                  </p>
                )}
                {item.modifiers?.map((m, i) => (
                  <p key={`${m.optionId ?? m.name}-${i}`} className="item-details text-xs text-gray-500 ml-2">
                    + {m.name}
                  </p>
                ))}
                {item.notes && (
                  <p className="item-details text-xs text-gray-500 ml-2 italic">Note: {item.notes}</p>
                )}
              </div>
            )) : (
              <p className="text-gray-500 text-center">No items</p>
            )}
          </div>

          <Separator className="separator my-3 border-dashed" />

          {/* Totals */}
          <div className="totals space-y-1">
            <div className="total-line flex justify-between">
              <span>Subtotal</span>
              <span>${subtotal.toFixed(2)}</span>
            </div>
            {discount > 0 && (
              <div className="total-line flex justify-between text-red-600">
                <span>Discount</span>
                <span>-${discount.toFixed(2)}</span>
              </div>
            )}
            <div className="total-line flex justify-between">
              <span>Tax</span>
              <span>${tax.toFixed(2)}</span>
            </div>
            {tip > 0 && (
              <div className="total-line flex justify-between">
                <span>Tip</span>
                <span>${tip.toFixed(2)}</span>
              </div>
            )}
            <div className="grand-total flex justify-between font-bold text-base border-t border-dashed pt-2 mt-2">
              <span>TOTAL</span>
              <span>${total.toFixed(2)}</span>
            </div>
          </div>

          <Separator className="separator my-3 border-dashed" />

          {/* Transaction Info */}
          <div className="text-center text-xs space-y-1">
            <p>{currentDate}</p>
            <p>Order #{orderId.slice(0, 8).toUpperCase()}</p>
            <p>Payment: {paymentMethod.toUpperCase()}</p>
            {paymentReferences.map((p) => (
              <p key={`${p.name}-${p.reference}`}>{p.name}: {p.reference}</p>
            ))}
            {authCode && <p>Auth: {authCode}</p>}
          </div>

          {/* Barcode */}
          {settings.receiptShowBarcode !== false && (
            <div className="barcode text-center mt-4">
              {/*
                A real Code 39 symbol, not the black rectangle that used to sit
                here. The payload is the same eight characters the text below
                shows and the returns dialog asks for, so a cashier can scan the
                receipt to start a return rather than reading it out.
              */}
              <Barcode value={orderId.slice(0, 8)} className="mx-auto" height={40} />
              <p className="barcode-text text-xs mt-1">*{orderId.slice(0, 8).toUpperCase()}*</p>
            </div>
          )}

          {/* Footer */}
          {settings.receiptFooterText && (
            <>
              <Separator className="separator my-3 border-dashed" />
              <div className="footer text-center text-xs whitespace-pre-line text-gray-600">
                {settings.receiptFooterText}
              </div>
            </>
          )}
        </div>

        {/* Send Options */}
        <div className="space-y-4 py-4">
          <div className="space-y-2">
            <Label htmlFor="receipt-email" className="text-foreground">Email Receipt</Label>
            <div className="flex gap-2">
              <Input
                id="receipt-email"
                type="email"
                placeholder="customer@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="bg-background border-border flex-1"
              />
              <Button onClick={handleSendEmail} disabled={sending} className="bg-primary text-primary-foreground">
                <Mail className="w-4 h-4 mr-2" />
                Send
              </Button>
            </div>
          </div>
          {smsIsSetUp(settings) && (
            <div className="space-y-2">
              <Label htmlFor="receipt-phone" className="text-foreground">Text Receipt</Label>
              <div className="flex gap-2">
                <PhoneInput
                  id="receipt-phone"
                  value={phone}
                  onChange={setPhone}
                  className="bg-background border-border flex-1"
                />
                <Button onClick={handleText} disabled={texting || phone.length !== 10} className="bg-primary text-primary-foreground">
                  <MessageSquare className="w-4 h-4 mr-2" />
                  Text receipt
                </Button>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="flex gap-2">
          <Button variant="outline" onClick={handlePrint}>
            <Printer className="w-4 h-4 mr-2" />
            Print
          </Button>
          <Button variant="outline" onClick={onClose} className="border-border">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
