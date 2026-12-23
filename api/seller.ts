import { api } from './client';
import { privateReadOptions } from './privateReads';
import type { SellerOrder, SellerStats } from '@/types';
import type { PayoutCountry } from '@/lib/payoutCountry';

export interface SellerOrderListParams {
  status_filter?: 'pending_delivery' | 'delivered' | 'completed';
  limit: number;
  offset: number;
}

export const SELLER_ORDERS_MAX_LIMIT = 100;

export const getSellerStats = () => api.get<SellerStats>('/seller/stats');
export const getSellerFinancials = () => api.get('/seller/financials');
export const getSellerOrders = (params: SellerOrderListParams) =>
  api.get<SellerOrder[]>('/seller/orders', { params });

export type SellerPayoutRequestStatus = 'pending' | 'approved' | 'declined';

export interface SellerPayoutRequestInput {
  id: string;
  reason: string;
  terms_acceptance_id: string;
  identity_event_id: string;
  identity_version: number;
}

export const getSellerPayouts = (signal: AbortSignal) =>
  api.get<{
    seller_payout_method: 'connect' | 'held';
    request_enabled: boolean;
    requests: { status: SellerPayoutRequestStatus }[];
    // Seller-only; absent until the backend ships it.
    payout_country?: PayoutCountry | null;
  }>(
    '/seller/payouts', { ...privateReadOptions, signal },
  );

export const submitSellerPayoutRequest = (payload: SellerPayoutRequestInput, signal: AbortSignal) =>
  api.post<{ status: SellerPayoutRequestStatus }>('/seller/payout-requests', payload, { signal });
