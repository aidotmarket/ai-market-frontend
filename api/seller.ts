import { api } from './client';
import { privateReadOptions } from './privateReads';
import type { SellerOrder, SellerStats } from '@/types';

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

export const getSellerPayouts = (signal: AbortSignal) =>
  api.get<{ request_enabled: boolean; requests: { status: SellerPayoutRequestStatus }[] }>(
    '/seller/payouts', { ...privateReadOptions, signal },
  );
