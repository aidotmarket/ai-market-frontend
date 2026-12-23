/**
 * @vitest-environment jsdom
 */
import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import ListingLiveShareCard from './ListingLiveShareCard';
import { promoteShare } from '@/tests/fixtures/promote';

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
  beforeEach(() => {
    fetchListingShare.mockReset();
    fetchListingShare.mockResolvedValue(promoteShare());
  });

  it('offers direct X and LinkedIn share buttons for the live listing, loading the share data as it appears', async () => {
    render(<ListingLiveShareCard listingId="listing-1" title="Retail Footfall 2026" onDismiss={vi.fn()} />);
    const card = screen.getByRole('region', { name: 'Share your live listing' });
    expect(screen.getByRole('heading', { name: 'Your listing is live. Share it on X or LinkedIn.' })).toBeTruthy();
    expect(card.textContent).toContain('Tell your network about Retail Footfall 2026.');
    expect(card.textContent).toContain('Each button opens a new post with a link to your listing. For LinkedIn, we copy your caption for you to paste, or show it here for you to copy.');
    expect(screen.getByRole('button', { name: 'Share on X' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Share on LinkedIn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More channels / Edit caption' })).toBeTruthy();
    await waitFor(() => expect(fetchListingShare).toHaveBeenCalledTimes(1));
    expect(fetchListingShare).toHaveBeenCalledWith('listing-1', undefined);
  });

  it('hides itself, heading included, when sharing is unavailable', async () => {
    fetchListingShare.mockResolvedValue(promoteShare(false));
    render(<Harness />);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Share your live listing' })).toBeNull());
    expect(screen.queryByText("Sharing isn't available yet.")).toBeNull();
    expect(screen.queryByText('Your listing is live. Share it on X or LinkedIn.')).toBeNull();
  });

  it('moves focus to the next control when it hides after a click on a share button', async () => {
    let resolve!: (value: ReturnType<typeof promoteShare>) => void;
    fetchListingShare.mockReturnValue(new Promise((done) => { resolve = done; }));
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(<Harness />);
    const linkedIn = screen.getByRole('button', { name: 'Share on LinkedIn' });
    linkedIn.focus();
    fireEvent.click(linkedIn);
    resolve(promoteShare(false));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Share your live listing' })).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next control' }));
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
