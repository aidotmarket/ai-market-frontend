import { api } from './client';
import { privateReadOptions } from './privateReads';
import type { BuyerOrder, BuyerOrderDetail, OrderEvent, OrderAccessResponse } from '@/types';

export interface MyOrdersPaging {
  limit?: number;
  offset?: number;
  fresh?: boolean;
}

export async function getMyOrders(paging?: MyOrdersPaging): Promise<BuyerOrder[]> {
  const params = paging === undefined ? undefined : {
    limit: Number.isFinite(paging.limit) ? Math.min(100, Math.max(1, Math.trunc(paging.limit!))) : 50,
    offset: Number.isFinite(paging.offset) ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.trunc(paging.offset!))) : 0,
  };
  const res = await (params === undefined
    ? api.get<(BuyerOrder & {amount_cents?: number})[]>('/orders/mine')
    : api.get<(BuyerOrder & {amount_cents?: number})[]>('/orders/mine', {
      ...(paging?.fresh ? privateReadOptions : {}), params,
    }));
  return res.data.map(order => ({...order,
    amount: typeof order.amount_cents === 'number' ? order.amount_cents / 100 : order.amount,
  }));
}

export async function getOrder(orderId: string, options?: { signal: AbortSignal }): Promise<BuyerOrderDetail> {
  const res = await api.get<BuyerOrderDetail & {amount_cents?: number; listing_snapshot?: {title?: string}}>(
    `/orders/${encodeURIComponent(orderId)}`, { ...privateReadOptions, ...options },
  );
  const data = res.data;
  return parseOrderDetail(data);
}

export function parseOrderDetail(data: BuyerOrderDetail & {amount_cents?: number; listing_snapshot?: {title?: string}}): BuyerOrderDetail {
  return {...data,
    amount: typeof data.amount_cents === 'number' ? data.amount_cents / 100 : data.amount,
    listing_title: data.listing_snapshot?.title ?? data.listing_title ?? 'Purchased data',
  };
}

export interface SellerMoneyStatement {
  R: number | null;
  fee_snapshot_state: string | null;
  net_transfer_cents: number;
  provider_ids: { transfer_id: string | null };
}

export async function getSellerMoneyStatement(orderId: string, signal: AbortSignal): Promise<SellerMoneyStatement> {
  const res = await api.get<{ seller_statement: SellerMoneyStatement }>(
    `/orders/${encodeURIComponent(orderId)}/money-statement`, { ...privateReadOptions, signal },
  );
  return res.data.seller_statement;
}

export async function getOrderEvents(orderId: string): Promise<OrderEvent[]> {
  const res = await api.get<OrderEvent[]>(`/orders/${encodeURIComponent(orderId)}/events`, privateReadOptions);
  return res.data;
}

export async function getOrderAccess(orderId: string): Promise<OrderAccessResponse> {
  const res = await api.get<OrderAccessResponse>(`/orders/${encodeURIComponent(orderId)}/access`, privateReadOptions);
  return res.data;
}
