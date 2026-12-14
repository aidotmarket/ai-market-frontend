// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createListingReturnGuard } from './listing-return-guard';
import { createScopedPurchaseLookup } from './scoped-purchase-lookup';

const { getMyOrders } = vi.hoisted(() => ({ getMyOrders: vi.fn() }));
vi.mock('@/api/orders', () => ({ getMyOrders }));

afterEach(() => {
  cleanup();
  getMyOrders.mockReset();
});

describe('listing return guard', () => {
  it('keeps independent refusals for each buyer and listing pair', () => {
    const guard = createListingReturnGuard();
    guard.requireReturn('buyer-a', 'listing-a');

    expect(guard.isReturnRequired('buyer-b', 'listing-a')).toBe(false);
    expect(guard.isReturnRequired('buyer-a', 'listing-b')).toBe(false);

    guard.requireReturn('buyer-b', 'listing-a');
    guard.requireReturn('buyer-a', 'listing-a');

    expect(guard.isReturnRequired('buyer-a', 'listing-a')).toBe(true);
    expect(guard.isReturnRequired('buyer-b', 'listing-a')).toBe(true);
    expect(guard.isReturnRequired('buyer-b', 'listing-b')).toBe(false);
  });

  it('keeps separate mounted page instances independent', () => {
    const first = createListingReturnGuard();
    first.requireReturn('buyer-a', 'listing-a');

    const second = createListingReturnGuard();

    expect(second.isReturnRequired('buyer-a', 'listing-a')).toBe(false);
    expect(first.isReturnRequired('buyer-a', 'listing-a')).toBe(true);
  });

  it.each(['absent', 'created'] as const)('keeps A’s refusal through A → B → A and a renewed %s lookup', async kind => {
    const guard = createListingReturnGuard();
    const lookup = createScopedPurchaseLookup();
    const scope = { buyerId: 'buyer-a', listingId: 'listing-a', sessionGeneration: 1 };
    lookup.setScope(scope);
    guard.requireReturn(scope.buyerId, scope.listingId);

    lookup.setScope({ ...scope, buyerId: 'buyer-b' });
    getMyOrders.mockResolvedValueOnce([]);
    await lookup.check();
    expect(lookup.getResult().kind).toBe('absent');
    expect(guard.isReturnRequired('buyer-b', scope.listingId)).toBe(false);
    guard.requireReturn('buyer-b', scope.listingId);

    const orders = kind === 'absent' ? [] : [
      { id: 'order-a', listing_id: scope.listingId, status: 'created' },
    ];
    lookup.setScope(scope);
    getMyOrders.mockResolvedValueOnce(orders);
    await lookup.check();
    expect(lookup.getResult().kind).toBe(kind);
    expect(guard.isReturnRequired(scope.buyerId, scope.listingId)).toBe(true);

    lookup.setScope({ ...scope, sessionGeneration: 2 });
    getMyOrders.mockResolvedValueOnce(orders);
    await lookup.check();
    expect(lookup.getResult().kind).toBe(kind);
    expect(guard.isReturnRequired(scope.buyerId, scope.listingId)).toBe(true);
    expect(guard.isReturnRequired('buyer-b', scope.listingId)).toBe(true);
  });

  it('survives a version change and purchase child remount until the listing page remounts', () => {
    function ListingVisit({ version }: { version?: string }) {
      const [guard] = useState(createListingReturnGuard);
      return version && <PurchaseScreen key={version} guard={guard} />;
    }

    function PurchaseScreen({ guard }: { guard: ReturnType<typeof createListingReturnGuard> }) {
      const [consent, setConsent] = useState(false);
      return (
        <>
          <label>
            Consent
            <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
          </label>
          <output>{String(guard.isReturnRequired('buyer-a', 'listing-a'))}</output>
          <button onClick={() => {
            guard.requireReturn('buyer-a', 'listing-a');
            setConsent(false);
          }}>Refuse review</button>
        </>
      );
    }

    const page = render(<ListingVisit version="v1" />);
    const consent = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Consent' });
    const requiresReturn = () => screen.getByRole('status').textContent;
    expect(requiresReturn()).toBe('false');

    fireEvent.click(consent);
    expect(consent.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Refuse review' }));
    expect(consent.checked).toBe(false);
    expect(requiresReturn()).toBe('true');

    page.rerender(<ListingVisit version="v2" />);
    expect(requiresReturn()).toBe('true');
    page.rerender(<ListingVisit />);
    expect(screen.queryByRole('status')).toBeNull();
    page.rerender(<ListingVisit version="v2" />);
    expect(requiresReturn()).toBe('true');

    page.unmount();
    render(<ListingVisit version="v2" />);
    expect(requiresReturn()).toBe('false');
  });
});
