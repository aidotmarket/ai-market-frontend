/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import PublicListingShareButton, { publicShareLinks } from './PublicListingShareButton';

const url = 'https://ai.market/listings/retail-footfall';
const title = 'Retail Footfall & Dwell';

describe('PublicListingShareButton', () => {
  beforeEach(() => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
  });

  it('opens a menu with copy link, X and LinkedIn options', () => {
    render(<PublicListingShareButton url={url} title={title} />);
    const toggle = screen.getByRole('button', { name: 'Share' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Share on X' })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const x = screen.getByRole('link', { name: 'Share on X' });
    const linkedIn = screen.getByRole('link', { name: 'Share on LinkedIn' });
    expect(x.getAttribute('href')).toBe(publicShareLinks(url, title).x);
    expect(new URL(x.getAttribute('href')!).searchParams.get('url')).toBe(url);
    expect(new URL(x.getAttribute('href')!).searchParams.get('text')).toBe(`${title} on ai.market`);
    expect(linkedIn.getAttribute('href')).toBe(`https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(url)}`);
    for (const link of [x, linkedIn]) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    }
  });

  it('copies the canonical listing URL', async () => {
    render(<PublicListingShareButton url={url} title={title} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(url);
    expect(await screen.findByRole('button', { name: 'Link copied' })).toBeTruthy();
  });

  it('reports a clipboard failure', async () => {
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'));
    render(<PublicListingShareButton url={url} title={title} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(await screen.findByRole('button', { name: 'Could not copy link' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Could not copy link to clipboard');
  });

  it('closes on Escape and outside clicks', () => {
    render(<div><p>outside</p><PublicListingShareButton url={url} title={title} /></div>);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('link', { name: 'Share on X' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    fireEvent.pointerDown(screen.getByText('outside'));
    expect(screen.queryByRole('link', { name: 'Share on X' })).toBeNull();
  });

  it('returns focus to Share when Escape closes the menu from inside', () => {
    render(<PublicListingShareButton url={url} title={title} />);
    const toggle = screen.getByRole('button', { name: 'Share' });
    fireEvent.click(toggle);
    const linkedIn = screen.getByRole('link', { name: 'Share on LinkedIn' });
    linkedIn.focus();
    fireEvent.keyDown(linkedIn, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Share this listing' })).toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('closes when keyboard focus leaves the menu, but not while it moves inside', () => {
    render(<div><PublicListingShareButton url={url} title={title} /><a href="/next">Next link</a></div>);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const copy = screen.getByRole('button', { name: 'Copy link' });
    const linkedIn = screen.getByRole('link', { name: 'Share on LinkedIn' });
    copy.focus();
    linkedIn.focus();
    expect(screen.getByRole('group', { name: 'Share this listing' })).toBeTruthy();
    // A mouse press on an item that does not take focus (Safari) blurs with no related target.
    fireEvent.blur(linkedIn, { relatedTarget: null });
    expect(screen.getByRole('group', { name: 'Share this listing' })).toBeTruthy();
    act(() => screen.getByRole('link', { name: 'Next link' }).focus());
    expect(screen.queryByRole('group', { name: 'Share this listing' })).toBeNull();
  });
});
