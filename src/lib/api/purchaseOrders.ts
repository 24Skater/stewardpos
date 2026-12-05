import { apiClient } from '../api-client';
import { qs } from './qs';

export type PurchaseOrderStatus = 'draft' | 'sent' | 'partly_received' | 'received' | 'closed' | 'cancelled';

export interface Vendor {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  externalSource: string | null;
  externalId: string | null;
}

export interface VendorInput {
  name: string;
  email?: string | null;
  phone?: string | null;
}

export interface PurchaseOrder {
  id: string;
  number: number;
  /** `PO-000123`. */
  displayNumber: string;
  vendorId: string;
  vendorName: string;
  status: PurchaseOrderStatus;
  /** `YYYY-MM-DD`. */
  expectedAt: string | null;
  notes: string | null;
  createdAt: number;
}

export interface PurchaseOrderLine {
  id: string;
  productId: string;
  productName: string | null;
  sku: string | null;
  variantId: string | null;
  qtyOrdered: number;
  qtyReceived: number;
  /** Dollars. */
  unitCost: number;
  lineTotal: number;
}

export interface PurchaseOrderDetail extends PurchaseOrder {
  /** Dollars. */
  total: number;
  lines: PurchaseOrderLine[];
}

export interface NewPurchaseOrderLine {
  productId: string;
  variantId?: string | null;
  qtyOrdered: number;
  unitCostCents: number;
}

export interface NewPurchaseOrder {
  vendorId: string;
  expectedAt?: string | null;
  notes?: string | null;
  lines: NewPurchaseOrderLine[];
}

export interface ReceiveLine {
  lineId: string;
  qty: number;
  unitCostCents?: number;
}

export type PurchaseOrderAction = 'send' | 'cancel' | 'close';

export interface PurchaseOrderListQuery {
  status?: PurchaseOrderStatus;
  vendorId?: string;
  limit?: number;
  offset?: number;
}

export interface PurchaseOrderPage {
  purchaseOrders: PurchaseOrder[];
  total: number;
  hasMore: boolean;
}

export interface SuggestedLine {
  productId: string;
  variantId: string;
  productName: string;
  sku: string | null;
  stock: number;
  threshold: number;
  qtyOrdered: number;
  /** Cents; null when the variant was never ordered before. */
  unitCostCents: number | null;
}

export interface SuggestedPurchaseOrder {
  /** Null for variants never ordered from anyone. */
  vendorId: string | null;
  vendorName: string | null;
  lines: SuggestedLine[];
}

/** `inventory` read/write. Requests carry cents, responses dollars. */
export const vendorsApi = {
  list: () => apiClient.get<Vendor[]>('/api/vendors'),
  create: (body: VendorInput) => apiClient.post<Vendor>('/api/vendors', body),
  update: (id: string, body: Partial<VendorInput>) => apiClient.patch<Vendor>(`/api/vendors/${id}`, body),
};

export const purchaseOrdersApi = {
  list: async (query: PurchaseOrderListQuery = {}): Promise<PurchaseOrderPage> => {
    const { data, meta } = await apiClient.getList<PurchaseOrder[]>(`/api/purchase-orders${qs(query)}`);
    return { purchaseOrders: data, total: Number(meta?.total ?? data.length), hasMore: meta?.hasMore === true };
  },
  get: (id: string) => apiClient.get<PurchaseOrderDetail>(`/api/purchase-orders/${id}`),
  suggested: () => apiClient.get<SuggestedPurchaseOrder[]>('/api/purchase-orders/suggested'),
  create: (body: NewPurchaseOrder) => apiClient.post<PurchaseOrderDetail>('/api/purchase-orders', body),
  transition: (id: string, action: PurchaseOrderAction) => apiClient.post<PurchaseOrderDetail>(`/api/purchase-orders/${id}/${action}`),
  receive: (id: string, lines: ReceiveLine[]) =>
    apiClient.post<PurchaseOrderDetail & { receivedInFull: boolean }>(`/api/purchase-orders/${id}/receive`, { lines }),
  /** Emails the PDF to the vendor; the order's status does not change. */
  email: (id: string) => apiClient.post<{ emailStatus: string; emailDetail?: string }>(`/api/purchase-orders/${id}/email`),
  downloadPdf: (id: string) => apiClient.getBlob(`/api/purchase-orders/${id}/pdf`),
};
