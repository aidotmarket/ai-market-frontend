/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import ListingLiveShareCard from './ListingLiveShareCard';

const { fetchListingShare } = vi.hoisted(() => ({ fetchListingShare: vi.fn() }));
vi.mock('@/api/share', () => ({ fetchListingShare, updateListingShareCaption: vi.fn() }));

describe('ListingLiveShareCard', () => {
  it('celebrates the live listing with direct X and LinkedIn share buttons', () => {
    render(<ListingLiveShareCard listingId="listing-1" title="Retail Footfall 2026" />);
    const card = screen.getByRole('region', { name: 'Share your live listing' });
    expect(card.textContent).toContain('Your listing is live — share it on X or LinkedIn');
    expect(card.textContent).toContain('Retail Footfall 2026');
    expect(screen.getByRole('button', { name: 'Share on X' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Share on LinkedIn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More channels / Edit caption' })).toBeTruthy();
    expect(fetchListingShare).not.toHaveBeenCalled();
  });

  it('can be dismissed', () => {
    render(<ListingLiveShareCard listingId="listing-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss share prompt' }));
    expect(screen.queryByRole('region', { name: 'Share your live listing' })).toBeNull();
  });
});
