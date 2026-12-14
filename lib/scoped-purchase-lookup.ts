import { getMyOrders } from '@/api/orders';
import { isExistingPurchaseStatus } from '@/lib/order-status';

const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const NON_PURCHASE_STATUSES = ['refunded', 'cancelled', 'payment_failed'];

type PurchaseScope = Readonly<{
  buyerId: string;
  listingId: string;
  sessionGeneration: number;
}>;

type PurchaseOrder = Readonly<{
  id: string;
  status: string;
  access_expired?: boolean;
}>;

export type PurchaseLookupResult =
  | { readonly kind: 'idle' | 'pending' | 'unavailable' | 'absent' }
  | { readonly kind: 'created' | 'protected'; readonly order: PurchaseOrder };

function isOrderRow(value: unknown, buyerId: string): value is PurchaseOrder & { listing_id: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === 'string' && row.id.trim().length > 0
    && typeof row.listing_id === 'string' && row.listing_id.trim().length > 0
    && typeof row.status === 'string'
    && (row.access_expired === undefined || typeof row.access_expired === 'boolean')
    && (!Object.hasOwn(row, 'buyer_id') || row.buyer_id === buyerId);
}

// Keep one lookup per purchase surface. Set the scope on each identity
// transition and clear it on departure so a returning buyer starts fresh.
export function createScopedPurchaseLookup(purpose: 'direct' | 'handoff' = 'direct') {
  let scope: PurchaseScope | null = null;
  let attempt = 0;
  let result: PurchaseLookupResult = { kind: 'idle' };

  function setScope(next: PurchaseScope | null) {
    if (scope?.buyerId === next?.buyerId && scope?.listingId === next?.listingId
      && scope?.sessionGeneration === next?.sessionGeneration) return;
    scope = next && { ...next };
    attempt += 1;
    result = { kind: 'idle' };
  }

  // Every explicit recheck starts at offset zero and supersedes any pending read.
  async function check(isCurrent = () => true): Promise<void> {
    if (!scope || !isCurrent()) return;
    const { buyerId, listingId } = scope;
    const request = ++attempt;
    result = { kind: 'pending' };

    const seen = new Set<string>();
    let created: PurchaseOrder | undefined;

    try {
      for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
        const page: unknown = await getMyOrders({
          limit: PAGE_SIZE, offset: pageIndex * PAGE_SIZE, ...(purpose === 'handoff' ? { fresh: true } : {}),
        });
        if (request !== attempt || !isCurrent()) return;
        if (!Array.isArray(page) || page.length > PAGE_SIZE) {
          result = { kind: 'unavailable' };
          return;
        }

        let protectedOrder: PurchaseOrder | undefined;
        for (const row of page) {
          if (!isOrderRow(row, buyerId) || seen.has(row.id)) {
            result = { kind: 'unavailable' };
            return;
          }
          seen.add(row.id);
          // Handoff preflight excludes only cancelled and refunded orders.
          const failedPayment = purpose === 'handoff' && row.status === 'payment_failed';
          if (!failedPayment && NON_PURCHASE_STATUSES.includes(row.status)) continue;
          if (!failedPayment && !isExistingPurchaseStatus(row.status)) {
            result = { kind: 'unavailable' };
            return;
          }
          if (row.listing_id !== listingId) continue;
          if (purpose === 'handoff' && !/^[A-Za-z0-9_-]+$/.test(row.id)) {
            result = { kind: 'unavailable' };
            return;
          }

          const order = { id: row.id, status: row.status, access_expired: row.access_expired };
          if (purpose === 'direct' && row.status === 'created') created ??= order;
          else protectedOrder ??= order;
        }

        if (protectedOrder) {
          result = { kind: 'protected', order: protectedOrder };
          return;
        }
        if (page.length < PAGE_SIZE) {
          result = created ? { kind: 'created', order: created } : { kind: 'absent' };
          return;
        }
      }
    } catch {
      // A failed read cannot establish absence, even after earlier pages succeeded.
      if (request !== attempt) return;
    }

    result = { kind: 'unavailable' };
  }

  return { setScope, check, getResult: () => result };
}
