/**
 * @vitest-environment jsdom
 */
import React, { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import ListingLiveShareCard from './ListingLiveShareCard';

const { fetchListingShare } = vi.hoisted(() => ({ fetchListingShare: vi.fn() }));
vi.mock('@/api/share', () => ({ fetchListingShare, updateListingShareCaption: vi.fn() }));

function Harness() {
  const [shown, setShown] = useState(true);
  return (
    <div>
      {shown && <ListingLiveShareCard listingId="listing-1" onDismiss={() => setShown(false)} />}
      <button type="button">Next control</button>
    </div>
  );
}

describe('ListingLiveShareCard', () => {
  it('offers direct X and LinkedIn share buttons for the live listing', () => {
    render(<ListingLiveShareCard listingId="listing-1" title="Retail Footfall 2026" onDismiss={vi.fn()} />);
    const card = screen.getByRole('region', { name: 'Share your live listing' });
    expect(screen.getByRole('heading', { name: 'Your listing is live. Share it on X or LinkedIn.' })).toBeTruthy();
    expect(card.textContent).toContain('Tell your network about Retail Footfall 2026.');
    expect(card.textContent).toContain('Each button opens a new post with a link to your listing. For LinkedIn, we copy your caption for you to paste.');
    expect(screen.getByRole('button', { name: 'Share on X' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Share on LinkedIn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More channels / Edit caption' })).toBeTruthy();
    expect(fetchListingShare).not.toHaveBeenCalled();
  });

  it('names Not now by its visible label and moves focus to the next control when dismissed', () => {
    render(<Harness />);
    const notNow = screen.getByRole('button', { name: 'Not now' });
    notNow.focus();
    fireEvent.click(notNow);
    expect(screen.queryByRole('region', { name: 'Share your live listing' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next control' }));
  });
});
