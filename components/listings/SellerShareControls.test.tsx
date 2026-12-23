/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ListingShareResponse, PromoteNetwork } from '@/api/share';
import SellerShareControls, { quickShareUrl, type ListingShareRequests } from './SellerShareControls';
import ShareKitModal from './ShareKitModal';
import { promoteShare } from '@/tests/fixtures/promote';

const { fetchListingShare, updateListingShareCaption } = vi.hoisted(() => ({
  fetchListingShare: vi.fn(),
  updateListingShareCaption: vi.fn(),
}));

vi.mock('@/api/share', () => ({
  fetchListingShare,
  updateListingShareCaption,
}));

function makeShare(overrides: Partial<ListingShareResponse> = {}): ListingShareResponse {
  return {
    promote: promoteShare().promote,
    listing_id: 'listing-1',
    short_code: 'AbC123xYz987',
    share_url: 'https://ai.market/l/AbC123xYz987',
    card_url: 'https://ai.market/l/AbC123xYz987/card.png?v=hash-1',
    locale: 'en_US',
    caption: {
      locale: 'en_US',
      og_title: 'Shared Dataset',
      og_description: 'A dataset ready for marketplace sharing.',
      caption_text: 'Use this dataset to benchmark marketplace demand.',
      status: 'machine',
      confidence: 0.91,
    },
    ...overrides,
  };
}

function makeRefreshedShare(title: string, text: string, caption = makeShare().caption) {
  const promote = promoteShare().promote!;
  const x = promote.links.x!;
  const compose = new URL(x.compose_url);
  compose.searchParams.set('text', text);
  return makeShare({
    caption,
    promote: {
      ...promote,
      share_title: title,
      copy_text: text,
      links: { ...promote.links, x: { ...x, compose_url: compose.href } },
    },
  });
}

describe('SellerShareControls', () => {
  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => {
    fetchListingShare.mockReset();
    updateListingShareCaption.mockReset();
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
      share: undefined,
    });
  });

  it('loads and renders copy link, card preview, and current caption fields', async () => {
    const share = makeShare();
    fetchListingShare.mockResolvedValueOnce(share);

    render(<SellerShareControls listingId="listing-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));

    expect(await screen.findByRole('button', { name: 'Copy link' })).toBeTruthy();
    expect(screen.getByAltText('Share card preview').getAttribute('src')).toBe(share.card_url);
    expect(screen.getByDisplayValue('Shared Dataset')).toBeTruthy();
    expect(screen.getByDisplayValue('A dataset ready for marketplace sharing.')).toBeTruthy();
    expect(screen.getByDisplayValue('Use this dataset to benchmark marketplace demand.')).toBeTruthy();
  });

  it('renders a freshly minted owner fallback short code from the share fetch', async () => {
    fetchListingShare.mockResolvedValueOnce(makeShare({ short_code: 'FreshMint123' }));

    render(<SellerShareControls listingId="legacy-listing" />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));

    expect(await screen.findByText('Code: FreshMint123')).toBeTruthy();
    expect(fetchListingShare).toHaveBeenCalledWith('legacy-listing', undefined);
  });

  it('renders all seven payload composers with attributed links, counts, and rules', async () => {
    const share = makeShare();
    const promote = share.promote!;
    fetchListingShare.mockResolvedValueOnce(share);
    render(<SellerShareControls listingId="listing-1" compact />);

    const toggle = screen.getByRole('button', { name: 'More channels / Edit caption' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(fetchListingShare).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    await screen.findByRole('heading', { name: 'Promote your listing' });

    const networks: [PromoteNetwork, string][] = [
      ['x', 'X'], ['li', 'LinkedIn'], ['rd', 'Reddit'], ['bs', 'Bluesky'],
      ['wa', 'WhatsApp'], ['tg', 'Telegram'], ['em', 'Email'],
    ];
    expect(screen.getAllByRole('link')).toHaveLength(7);
    for (const [network, label] of networks) {
      const link = screen.getByRole('link', { name: label });
      const href = link.getAttribute('href')!;
      expect(href).toBe(promote.links[network]!.compose_url);
      expect(decodeURIComponent(href)).toContain(`/l/Code/${network}`);
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toBe('noopener noreferrer');
      link.addEventListener('click', (event) => event.preventDefault());
    }

    const table = screen.getByRole('table', { name: 'Share activity' });
    const xRow = within(table).getByRole('row', { name: 'X 10 3 Hidden 0' });
    expect(within(xRow).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['10', '3', 'Hidden', '0']);
    expect(screen.getByText(promote.rules)).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: 'X' }));
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('link', { name: 'LinkedIn' }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(promote.copy_text);
    expect(await screen.findByText('Caption copied. Paste it into your LinkedIn post.')).toBeTruthy();
    expect(updateListingShareCaption).not.toHaveBeenCalled();
  });

  it.each([null, promoteShare(false).promote])('requires an available Promote payload (%j)', async (promote) => {
    fetchListingShare.mockResolvedValueOnce(makeShare({ promote }));
    render(<SellerShareControls listingId="listing-1" />);

    const toggle = screen.getByRole('button', { name: 'More channels / Edit caption' });
    toggle.focus();
    fireEvent.click(toggle);

    const status = await screen.findByText("Sharing isn't available yet.");
    expect(document.activeElement).toBe(status);
    expect(screen.queryByRole('button', { name: /share/i })).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(fetchListingShare).toHaveBeenCalledTimes(1);
  });

  it('fetches once if sharing is closed and reopened while the request is pending', async () => {
    let resolveShare!: (data: ListingShareResponse) => void;
    fetchListingShare.mockReturnValueOnce(new Promise<ListingShareResponse>(resolve => { resolveShare = resolve; }));
    render(<React.StrictMode><SellerShareControls listingId="listing-1" /></React.StrictMode>);

    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hide channels' }));
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    resolveShare(makeShare());
    await screen.findByRole('heading', { name: 'Promote your listing' });
    fireEvent.click(screen.getByRole('button', { name: 'Hide channels' }));
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    expect(fetchListingShare).toHaveBeenCalledTimes(1);
  });

  it('keeps the LinkedIn composer link usable if clipboard access is denied', async () => {
    const share = makeShare();
    fetchListingShare.mockResolvedValueOnce(share);
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'));
    render(<SellerShareControls listingId="listing-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    const linkedIn = await screen.findByRole('link', { name: 'LinkedIn' });
    linkedIn.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(linkedIn);
    expect(await screen.findByText('Copy this caption to paste into LinkedIn.')).toBeTruthy();
    expect(screen.getByText(share.promote!.copy_text).closest('[role="status"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Share kit' })).toBeTruthy();
  });

  it('regenerates and accepts caption edits with the expected request bodies', async () => {
    const regeneratedCaption = {
      locale: 'en_US',
      og_title: 'Regenerated title',
      og_description: 'Regenerated description',
      caption_text: 'Regenerated caption',
      status: 'machine',
      confidence: 0.42,
    };
    const savedCaption = {
      locale: 'en_US',
      og_title: 'Seller title',
      og_description: 'Seller description',
      caption_text: 'Seller caption',
      status: 'seller_edited',
      confidence: 1,
    };
    const regenerated = makeRefreshedShare('Safe regenerated title', 'Safe regenerated text', regeneratedCaption);
    const saved = makeRefreshedShare('Safe saved title', 'Safe saved text', savedCaption);
    fetchListingShare.mockResolvedValueOnce(makeShare()).mockResolvedValueOnce(regenerated).mockResolvedValueOnce(saved);
    updateListingShareCaption
      .mockResolvedValueOnce({
        status: 'drafted',
        fallback_used: true,
        captions: [regeneratedCaption],
      })
      .mockResolvedValueOnce({
        status: 'accepted',
        caption: savedCaption,
      });

    const shareRequests: ListingShareRequests = new Map();
    const controls = <SellerShareControls listingId="listing-1" locale="en_US" shareRequests={shareRequests} />;
    const { unmount } = render(controls);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await screen.findByRole('button', { name: 'Regenerate' });

    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));

    await waitFor(() => {
      expect(updateListingShareCaption).toHaveBeenCalledWith('listing-1', {
        mode: 'regenerate',
        locale: 'en_US',
      });
    });
    expect(await screen.findByText('Fallback caption used. Review before posting.')).toBeTruthy();
    async function expectPromote(share: ListingShareResponse) {
      const { links, share_title, copy_text } = share.promote!;
      await waitFor(() => expect(screen.getByRole('link', { name: 'X' }).getAttribute('href')).toBe(links.x!.compose_url));
      fireEvent.click(screen.getByRole('button', { name: 'Share kit' }));
      const dialog = within(await screen.findByRole('dialog', { name: 'Share kit' }));
      expect(dialog.getByText(share_title)).toBeTruthy();
      expect(dialog.getByText(copy_text)).toBeTruthy();
      expect(dialog.getByRole('link', { name: 'X' }).getAttribute('href')).toBe(links.x!.compose_url);
      fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    }

    await expectPromote(regenerated);
    expect(fetchListingShare).toHaveBeenCalledTimes(2);

    fireEvent.change(screen.getByLabelText('OG title'), { target: { value: 'Seller title' } });
    fireEvent.change(screen.getByLabelText('OG description'), { target: { value: 'Seller description' } });
    fireEvent.change(screen.getByLabelText('Caption'), { target: { value: 'Seller caption' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save edit' }));

    await waitFor(() => {
      expect(updateListingShareCaption).toHaveBeenLastCalledWith('listing-1', {
        mode: 'accept_edit',
        locale: 'en_US',
        og_title: 'Seller title',
        og_description: 'Seller description',
        caption_text: 'Seller caption',
      });
    });
    expect(await screen.findByText('Caption status: seller_edited')).toBeTruthy();
    expect(screen.getByDisplayValue('Seller caption')).toBeTruthy();
    await expectPromote(saved);
    expect(fetchListingShare).toHaveBeenCalledTimes(3);

    unmount();
    render(controls);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await expectPromote(saved);
    expect(fetchListingShare).toHaveBeenCalledTimes(3);
  });

  it('saves German edits using the loaded share locale when the parent omits locale', async () => {
    const caption = {
      og_title: 'Deutscher Datensatz',
      og_description: 'Beschreibung',
      caption_text: 'Deutscher Text',
      status: 'seller_edited',
    };
    fetchListingShare.mockResolvedValue(makeShare({ locale: 'de', caption }));
    updateListingShareCaption.mockResolvedValueOnce({ status: 'accepted', caption });

    render(<SellerShareControls listingId="listing-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await screen.findByDisplayValue('Deutscher Text');
    expect(fetchListingShare).toHaveBeenCalledWith('listing-1', undefined);
    fireEvent.change(screen.getByLabelText('Caption'), { target: { value: 'Bearbeiteter Text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save edit' }));

    await waitFor(() => expect(updateListingShareCaption).toHaveBeenCalledTimes(1));
    expect(JSON.parse(JSON.stringify(updateListingShareCaption.mock.calls[0][1]))).toEqual({
      mode: 'accept_edit',
      locale: 'de',
      og_title: caption.og_title,
      og_description: caption.og_description,
      caption_text: 'Bearbeiteter Text',
    });
  });

  it('regenerates in the loaded German locale and selects its draft even when it is not first', async () => {
    const caption = {
      og_title: 'Deutscher Datensatz',
      og_description: 'Beschreibung',
      caption_text: 'Deutscher Text',
      status: 'seller_edited',
    };
    fetchListingShare.mockResolvedValue(makeShare({ locale: 'de', caption }));
    updateListingShareCaption.mockResolvedValueOnce({
      status: 'drafted',
      captions: [
        { ...caption, locale: 'en', caption_text: 'English draft' },
        { ...caption, locale: 'de', caption_text: 'Neuer deutscher Text' },
      ],
    });

    render(<SellerShareControls listingId="listing-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await screen.findByDisplayValue('Deutscher Text');
    expect(fetchListingShare).toHaveBeenCalledWith('listing-1', undefined);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));

    expect(await screen.findByDisplayValue('Neuer deutscher Text')).toBeTruthy();
    expect(JSON.parse(JSON.stringify(updateListingShareCaption.mock.calls[0][1]))).toEqual({
      mode: 'regenerate',
      locale: 'de',
    });
  });

  it.each([
    { name: 'explicit prop overrides loaded locale', locale: 'fr', loadedLocale: 'de', expectedLocale: 'fr' },
    { name: 'missing compatibility locale remains omitted', locale: undefined, loadedLocale: undefined, expectedLocale: undefined },
  ])('$name for both mutations and draft selection', async ({ locale, loadedLocale, expectedLocale }) => {
    const caption = {
      og_title: 'Loaded title',
      og_description: 'Loaded description',
      caption_text: 'Loaded caption',
      status: 'machine',
    };
    const selected = { ...caption, locale: expectedLocale, caption_text: 'Selected draft' };
    fetchListingShare.mockResolvedValue(makeShare({ locale: loadedLocale, caption }));
    updateListingShareCaption
      .mockResolvedValueOnce({
        status: 'drafted',
        captions: [{ ...caption, locale: 'de', caption_text: 'First draft' }, selected],
      })
      .mockResolvedValueOnce({ status: 'accepted', caption: selected });

    render(<SellerShareControls listingId="listing-1" locale={locale} />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await screen.findByDisplayValue('Loaded caption');
    expect(fetchListingShare).toHaveBeenCalledWith('listing-1', locale);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));
    await screen.findByDisplayValue('Selected draft');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save edit' }).hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Save edit' }));

    await waitFor(() => expect(updateListingShareCaption).toHaveBeenCalledTimes(2));
    const bodies = updateListingShareCaption.mock.calls.map(([, body]) => JSON.parse(JSON.stringify(body)));
    expect(bodies[0]).toEqual({ mode: 'regenerate', ...(expectedLocale === undefined ? {} : { locale: expectedLocale }) });
    expect(bodies[1]).toEqual({
      mode: 'accept_edit',
      ...(expectedLocale === undefined ? {} : { locale: expectedLocale }),
      og_title: selected.og_title,
      og_description: selected.og_description,
      caption_text: selected.caption_text,
    });
    if (expectedLocale === undefined) {
      for (const body of bodies) expect(body).not.toHaveProperty('locale');
    }
  });

  it.each(['unmatched', 'empty'])('preserves %s regenerated draft fallback behavior', async (kind) => {
    const share = makeShare({ locale: 'de' });
    const firstDraft = { ...share.caption!, locale: 'fr', caption_text: 'First available draft' };
    fetchListingShare.mockResolvedValue(share);
    updateListingShareCaption.mockResolvedValueOnce({
      status: 'drafted',
      captions: kind === 'empty' ? [] : [firstDraft, { ...firstDraft, locale: 'en', caption_text: 'Other draft' }],
    });

    render(<SellerShareControls listingId="listing-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await screen.findByDisplayValue(share.caption!.caption_text);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }));

    await waitFor(() => expect(updateListingShareCaption).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Regenerate' }).hasAttribute('disabled')).toBe(false));
    expect((screen.getByLabelText('Caption') as HTMLTextAreaElement).value).toBe(
      kind === 'empty' ? share.caption!.caption_text : firstDraft.caption_text,
    );
  });

  it('copies the share URL when native share is unavailable', async () => {
    const share = makeShare();
    fetchListingShare.mockResolvedValueOnce(share);

    render(<SellerShareControls listingId="listing-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Native share' }));

    await waitFor(() => {
      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(share.share_url);
    });
  });

  it.each(['try again', 'after remount'])('evicts a failed request and retries %s', async (retry) => {
    fetchListingShare.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(makeShare());
    const shareRequests: ListingShareRequests = new Map();
    const controls = <SellerShareControls listingId="listing-1" shareRequests={shareRequests} />;
    const { unmount } = render(controls);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));

    expect((await screen.findByRole('alert')).textContent).toContain('We could not load your sharing options just now.');
    expect(screen.queryByRole('button', { name: 'Copy link' })).toBeNull();
    expect(shareRequests.size).toBe(0);
    if (retry === 'try again') {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    } else {
      unmount();
      render(controls);
      expect(fetchListingShare).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    }
    expect(await screen.findByRole('button', { name: 'Copy link' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(fetchListingShare).toHaveBeenCalledTimes(2);
  });

  it.each(['panel', 'share kit', 'unavailable', 'failed'])('checks the server TTL before opening a composer (%s)', async (mode) => {
    const share = makeShare();
    share.promote!.ttl_seconds = 3;
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const composer = { href: '', rel: '', click: vi.fn() };
    const tab = { opener: window, document: { createElement: () => composer }, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    let resolveShare!: (data: ListingShareResponse) => void;
    let rejectShare!: (error: Error) => void;
    fetchListingShare.mockResolvedValueOnce(share).mockReturnValueOnce(
      new Promise<ListingShareResponse>((resolve, reject) => {
        resolveShare = resolve;
        rejectShare = reject;
      }),
    );
    render(<SellerShareControls listingId="listing-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    let x = await screen.findByRole('link', { name: 'X' });
    if (mode === 'share kit') {
      fireEvent.click(screen.getByRole('button', { name: 'Share kit' }));
      x = within(await screen.findByRole('dialog')).getByRole('link', { name: 'X' });
    }

    now.mockReturnValue(3999);
    x.addEventListener('click', (event) => event.preventDefault(), { once: true });
    fireEvent.click(x);
    expect(open).not.toHaveBeenCalled();
    expect(fetchListingShare).toHaveBeenCalledTimes(1);
    now.mockReturnValue(4000);
    expect(fireEvent.click(x)).toBe(false);
    expect(fetchListingShare).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(tab.opener).toBeNull();
    expect(composer.click).not.toHaveBeenCalled();

    const refreshed = makeRefreshedShare('Fresh title', 'Fresh text');
    if (mode === 'failed') {
      rejectShare(new Error('unavailable'));
      expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    } else if (mode === 'unavailable') {
      resolveShare(makeShare({ promote: promoteShare(false).promote }));
      expect(await screen.findByText("Sharing isn't available yet.")).toBeTruthy();
    } else {
      resolveShare(refreshed);
      await waitFor(() => expect(composer.click).toHaveBeenCalledTimes(1));
      expect(composer.href).toBe(refreshed.promote!.links.x!.compose_url);
      expect(composer.rel).toBe('noreferrer');
      return;
    }
    expect(composer.click).not.toHaveBeenCalled();
    expect(tab.close).toHaveBeenCalledTimes(1);
  });

  it('refreshes an expired payload when the seller reopens the panel', async () => {
    const share = makeShare();
    share.promote!.ttl_seconds = 3;
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const refreshed = makeRefreshedShare('Fresh title', 'Fresh text');
    fetchListingShare.mockResolvedValueOnce(share).mockResolvedValueOnce(refreshed);
    render(<SellerShareControls listingId="listing-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await screen.findByRole('link', { name: 'X' });
    fireEvent.click(screen.getByRole('button', { name: 'Hide channels' }));
    now.mockReturnValue(4000);
    expect(fetchListingShare).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await waitFor(() => expect(screen.getByRole('link', { name: 'X' }).getAttribute('href')).toBe(refreshed.promote!.links.x!.compose_url));
    expect(fetchListingShare).toHaveBeenCalledTimes(2);
  });
});

describe('SellerShareControls 1-click X & LinkedIn', () => {
  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => {
    fetchListingShare.mockReset();
    updateListingShareCaption.mockReset();
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
      share: undefined,
    });
  });

  function fakeTab() {
    const composer = { href: '', rel: '', click: vi.fn(), remove: vi.fn() };
    const body = { appendChild: vi.fn() };
    const tab = { opener: window, closed: false, document: { createElement: () => composer, body }, close: vi.fn() };
    return { composer, body, tab };
  }

  // Warm the payload the way "More channels" always has, then close the panel again.
  async function warm() {
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await screen.findByRole('heading', { name: 'Promote your listing' });
    fireEvent.click(screen.getByRole('button', { name: 'Hide channels' }));
  }

  // The fixture's caption differs from the server-cleaned copy_text the buttons must use.
  function shareWithUncleanCaption() {
    const share = makeShare({ caption: { ...makeShare().caption!, caption_text: 'Mail jo@example.com for a discount' } });
    expect(share.caption!.caption_text).not.toBe(share.promote!.copy_text);
    return share;
  }

  it('renders Share on X, Share on LinkedIn and More channels without fetching or nesting', () => {
    render(<SellerShareControls listingId="listing-1" compact />);
    expect(screen.getByRole('button', { name: 'Share on X' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Share on LinkedIn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More channels / Edit caption' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Share kit' })).toBeNull();
    expect(fetchListingShare).not.toHaveBeenCalled();
  });

  it('does not request the share data on hover, focus or pointer down, only on click', () => {
    render(<SellerShareControls listingId="listing-1" compact />);
    for (const name of ['Share on X', 'Share on LinkedIn', 'More channels / Edit caption']) {
      const button = screen.getByRole('button', { name });
      fireEvent.pointerEnter(button);
      fireEvent.focus(button);
      fireEvent.pointerDown(button);
    }
    expect(fetchListingShare).not.toHaveBeenCalled();
  });

  it('loads the share data when the controls appear if asked to, once under StrictMode', async () => {
    fetchListingShare.mockResolvedValue(makeShare());
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<React.StrictMode><SellerShareControls listingId="listing-1" compact prefetch /></React.StrictMode>);
    await waitFor(() => expect(fetchListingShare).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(screen.getByRole('button', { name: 'Share on LinkedIn' }));
    // Warm: the composer opens directly, with no reserved blank tab.
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(makeShare().promote!.links.li!.compose_url, '_blank', 'noopener,noreferrer');
    expect(fetchListingShare).toHaveBeenCalledTimes(1);
  });

  it('opens the attributed X composer in one click after a cold fetch, without copying', async () => {
    const share = makeShare();
    fetchListingShare.mockResolvedValueOnce(share);
    const { composer, body, tab } = fakeTab();
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<SellerShareControls listingId="listing-1" compact />);

    fireEvent.click(screen.getByRole('button', { name: 'Share on X' }));
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(tab.opener).toBeNull();
    await waitFor(() => expect(composer.click).toHaveBeenCalledTimes(1));
    expect(composer.href).toBe(share.promote!.links.x!.compose_url);
    expect(composer.rel).toBe('noopener noreferrer');
    expect(body.appendChild).toHaveBeenCalledWith(composer);
    expect(composer.remove).toHaveBeenCalledTimes(1);
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(fetchListingShare).toHaveBeenCalledTimes(1);
  });

  it('rejects non-https promote composer URLs and falls back to safe https intent URLs', async () => {
    const base = makeShare();
    const poisoned = makeShare({
      promote: {
        ...base.promote!,
        links: {
          ...base.promote!.links,
          x: { ...base.promote!.links.x!, compose_url: 'javascript:alert(1)', prefilled: false },
          li: { ...base.promote!.links.li!, compose_url: 'data:text/html,evil' },
        },
      },
    });
    fetchListingShare.mockResolvedValueOnce(poisoned);
    const { composer, tab } = fakeTab();
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<SellerShareControls listingId="listing-1" compact />);

    fireEvent.click(screen.getByRole('button', { name: 'Share on X' }));
    await waitFor(() => expect(composer.click).toHaveBeenCalledTimes(1));
    // The fallback composer still carries the tracked X link.
    expect(composer.href).toBe(
      `https://x.com/intent/post?url=${encodeURIComponent(base.promote!.links.x!.share_url)}&text=${encodeURIComponent(base.promote!.copy_text)}`,
    );
    expect(await screen.findByText('Copy this caption to paste into your X post.')).toBeTruthy();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Copy caption' }));
    expect(await screen.findByText('Caption copied — paste into your X post')).toBeTruthy();
  });

  it('copies the server-cleaned copy_text, not the raw caption, and opens LinkedIn when the payload is warm', async () => {
    const share = shareWithUncleanCaption();
    fetchListingShare.mockResolvedValueOnce(share);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<SellerShareControls listingId="listing-1" compact />);
    await warm();

    fireEvent.click(screen.getByRole('button', { name: 'Share on LinkedIn' }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(share.promote!.copy_text);
    expect(open).toHaveBeenCalledWith(share.promote!.links.li!.compose_url, '_blank', 'noopener,noreferrer');
    expect(await screen.findByText('Caption copied — paste into your LinkedIn post')).toBeTruthy();
    expect(screen.queryByText(share.caption!.caption_text)).toBeNull();
    expect(fetchListingShare).toHaveBeenCalledTimes(1);
  });

  it('keeps "Caption copied" until the page has had focus again for a few seconds, or the next action', async () => {
    fetchListingShare.mockResolvedValueOnce(makeShare());
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(<SellerShareControls listingId="listing-1" compact />);
    await warm();
    const message = 'Caption copied — paste into your LinkedIn post';

    fireEvent.click(screen.getByRole('button', { name: 'Share on LinkedIn' }));
    await screen.findByText(message);
    vi.useFakeTimers();
    try {
      act(() => { vi.advanceTimersByTime(60_000); });
      expect(screen.getByText(message)).toBeTruthy();
      act(() => { window.dispatchEvent(new Event('focus')); });
      act(() => { vi.advanceTimersByTime(4_000); });
      expect(screen.getByText(message)).toBeTruthy();
      act(() => { vi.advanceTimersByTime(1_000); });
      expect(screen.queryByText(message)).toBeNull();
    } finally {
      vi.useRealTimers();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Share on LinkedIn' }));
    await screen.findByText(message);
    fireEvent.click(screen.getByRole('button', { name: 'Share on X' }));
    expect(screen.queryByText(message)).toBeNull();
  });

  it('after a slow first click, shows copy_text with a copy button instead of copying from the unfocused page', async () => {
    const share = shareWithUncleanCaption();
    fetchListingShare.mockResolvedValueOnce(share);
    const { composer, tab } = fakeTab();
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<SellerShareControls listingId="listing-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Share on LinkedIn' }));
    await waitFor(() => expect(composer.click).toHaveBeenCalledTimes(1));
    expect(composer.href).toBe(share.promote!.links.li!.compose_url);
    expect(await screen.findByText('Copy this caption to paste into your LinkedIn post.')).toBeTruthy();
    expect(within(screen.getByRole('status')).getByText(share.promote!.copy_text)).toBeTruthy();
    expect(screen.queryByText(share.caption!.caption_text)).toBeNull();
    expect(screen.queryByText(/Caption copied/)).toBeNull();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();

    // The box waits for the seller to come back.
    act(() => { window.dispatchEvent(new Event('focus')); });
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.click(screen.getByRole('button', { name: 'Copy caption' }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(share.promote!.copy_text);
    expect(await screen.findByText('Caption copied — paste into your LinkedIn post')).toBeTruthy();
  });

  it('shows copy_text for manual copy when clipboard access is denied on a warm click', async () => {
    const share = shareWithUncleanCaption();
    fetchListingShare.mockResolvedValueOnce(share);
    vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'));
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<SellerShareControls listingId="listing-1" />);
    await warm();

    fireEvent.click(screen.getByRole('button', { name: 'Share on LinkedIn' }));
    expect(open).toHaveBeenCalledWith(share.promote!.links.li!.compose_url, '_blank', 'noopener,noreferrer');
    expect(await screen.findByText('Copy this caption to paste into your LinkedIn post.')).toBeTruthy();
    expect(within(screen.getByRole('status')).getByText(share.promote!.copy_text)).toBeTruthy();
    expect(screen.queryByText(share.caption!.caption_text)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Copy caption' }));
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith(share.promote!.copy_text);
    expect(await screen.findByText('Caption copied — paste into your LinkedIn post')).toBeTruthy();
  });

  it('says there is no caption to copy when copy_text is empty, and still opens LinkedIn', async () => {
    const share = makeShare({ promote: { ...makeShare().promote!, copy_text: '' } });
    fetchListingShare.mockResolvedValueOnce(share);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<SellerShareControls listingId="listing-1" />);
    await warm();

    fireEvent.click(screen.getByRole('button', { name: 'Share on LinkedIn' }));
    expect(open).toHaveBeenCalledWith(share.promote!.links.li!.compose_url, '_blank', 'noopener,noreferrer');
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
    expect(screen.getByText('There is no caption to copy for this listing. Your LinkedIn post will include the link to your listing.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy caption' })).toBeNull();
  });

  it.each(['Share on X', 'Share on LinkedIn'])('closes the reserved tab, reports unavailable sharing and keeps focus (%s)', async (name) => {
    fetchListingShare.mockResolvedValueOnce(makeShare({ promote: promoteShare(false).promote }));
    const { composer, tab } = fakeTab();
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<SellerShareControls listingId="listing-1" />);

    const button = screen.getByRole('button', { name });
    button.focus();
    fireEvent.click(button);
    const status = await screen.findByText("Sharing isn't available yet.");
    expect(document.activeElement).toBe(status);
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(composer.click).not.toHaveBeenCalled();
  });

  it('closes the reserved tab and opens nothing when the controls are removed while a click waits', async () => {
    let resolve!: (share: ListingShareResponse) => void;
    fetchListingShare.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const { composer, tab } = fakeTab();
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    const { unmount } = render(<SellerShareControls listingId="listing-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Share on X' }));
    unmount();
    expect(tab.close).toHaveBeenCalled();
    resolve(makeShare());
    await new Promise((done) => setTimeout(done, 0));
    expect(composer.click).not.toHaveBeenCalled();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it('closes the reserved tab and shows an error when the share fetch fails', async () => {
    fetchListingShare.mockRejectedValueOnce(new Error('unavailable'));
    const { composer, tab } = fakeTab();
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<SellerShareControls listingId="listing-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Share on X' }));
    expect(await screen.findByText('We could not load your sharing options just now. Try again.')).toBeTruthy();
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(composer.click).not.toHaveBeenCalled();
  });

  it('opens only X and LinkedIn composer hosts, and only an ai.market link through the fallback', async () => {
    const base = makeShare();
    const lookalike = makeShare({
      promote: {
        ...base.promote!,
        links: {
          ...base.promote!.links,
          x: { ...base.promote!.links.x!, compose_url: 'https://x.com.evil.test/intent/post?url=x' },
          li: { ...base.promote!.links.li!, compose_url: 'https://evil.test/?u=https://www.linkedin.com/' },
        },
      },
    });
    // A refused composer still shares the tracked network link when it is an ai.market link.
    expect(quickShareUrl('x', lookalike, lookalike.promote!)).toMatch(
      new RegExp(`^https://x\\.com/intent/post\\?url=${encodeURIComponent(base.promote!.links.x!.share_url)}&`),
    );
    expect(quickShareUrl('li', lookalike, lookalike.promote!)).toBe(
      `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(base.promote!.links.li!.share_url)}`,
    );

    const foreignTracked = makeShare({
      promote: { ...lookalike.promote!, links: { ...lookalike.promote!.links, li: { ...lookalike.promote!.links.li!, share_url: 'https://evil.test/l/li' } } },
    });
    expect(quickShareUrl('li', foreignTracked, foreignTracked.promote!)).toBe(
      `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(base.share_url)}`,
    );
    const foreign = { ...foreignTracked, share_url: 'https://evil.test/l/AbC123xYz987' };
    expect(quickShareUrl('li', foreign, foreign.promote!)).toBeNull();
    fetchListingShare.mockResolvedValueOnce(foreign);
    const { composer, tab } = fakeTab();
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<SellerShareControls listingId="listing-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Share on LinkedIn' }));
    // Retrying would get the same address back, so the message does not suggest it.
    expect(await screen.findByText('We could not open LinkedIn for this listing.')).toBeTruthy();
    expect(screen.queryByText(/Try again/)).toBeNull();
    expect(tab.close).toHaveBeenCalledTimes(1);
    expect(composer.click).not.toHaveBeenCalled();
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it('reserves one tab for a double click or repeated clicks while the payload loads', async () => {
    let resolve!: (share: ListingShareResponse) => void;
    fetchListingShare.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const { composer, tab } = fakeTab();
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<SellerShareControls listingId="listing-1" />);

    const x = screen.getByRole('button', { name: 'Share on X' });
    fireEvent.click(x, { detail: 1 });
    fireEvent.click(x, { detail: 2 });
    fireEvent.click(x, { detail: 1 });
    expect(open).toHaveBeenCalledTimes(1);
    resolve(makeShare());
    await waitFor(() => expect(composer.click).toHaveBeenCalledTimes(1));

    fireEvent.click(x, { detail: 2 });
    expect(open).toHaveBeenCalledTimes(1);
    fireEvent.click(x, { detail: 1 });
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenLastCalledWith(makeShare().promote!.links.x!.compose_url, '_blank', 'noopener,noreferrer');
  });

  it('closes the reserved tab when the seller leaves the page before the payload arrives', async () => {
    let resolve!: (share: ListingShareResponse) => void;
    fetchListingShare.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    const { composer, tab } = fakeTab();
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<SellerShareControls listingId="listing-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Share on LinkedIn' }));
    window.dispatchEvent(new Event('pagehide'));
    expect(tab.close).toHaveBeenCalledTimes(1);
    tab.closed = true;
    resolve(makeShare());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Share on LinkedIn' }).hasAttribute('disabled')).toBe(false));
    expect(composer.click).not.toHaveBeenCalled();
  });

  it('closes the reserved tab if it cannot be navigated', async () => {
    fetchListingShare.mockResolvedValueOnce(makeShare());
    const { tab } = fakeTab();
    tab.document.createElement = () => { throw new Error('blocked'); };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    render(<SellerShareControls listingId="listing-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Share on X' }));
    expect(await screen.findByText('We could not load your sharing options just now. Try again.')).toBeTruthy();
    expect(tab.close).toHaveBeenCalledTimes(1);
  });

  it('explains a blocked pop-up and how to allow it', async () => {
    fetchListingShare.mockResolvedValueOnce(makeShare());
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(<SellerShareControls listingId="listing-1" />);

    fireEvent.click(screen.getByRole('button', { name: 'Share on X' }));
    const status = await screen.findByText('Your browser blocked the new tab. Allow pop-ups for ai.market, then try again.');
    expect(status.closest('[role="status"]')).toBeTruthy();
  });

  it('keeps all seven channels and share activity one click away', async () => {
    fetchListingShare.mockResolvedValueOnce(makeShare());
    render(<SellerShareControls listingId="listing-1" compact />);
    fireEvent.click(screen.getByRole('button', { name: 'More channels / Edit caption' }));
    await screen.findByRole('heading', { name: 'Promote your listing' });
    for (const label of ['X', 'LinkedIn', 'Reddit', 'Bluesky', 'WhatsApp', 'Telegram', 'Email']) {
      expect(screen.getByRole('link', { name: label })).toBeTruthy();
    }
    expect(screen.getByRole('table', { name: 'Share activity' })).toBeTruthy();
    expect(screen.getByLabelText('Caption')).toBeTruthy();
  });
});

describe('ShareKitModal', () => {
  it('uses the server title, post text and email composer', () => {
    const share = makeShare();
    const promote = share.promote!;
    render(<ShareKitModal cardUrl={share.card_url} promote={promote} onClose={vi.fn()} />);

    const dialog = screen.getByRole('dialog', { name: 'Share kit' });
    expect(within(dialog).getByText(promote.share_title)).toBeTruthy();
    expect(within(dialog).getByText(promote.copy_text)).toBeTruthy();
    const email = within(dialog).getByRole('link', { name: 'Email' });
    expect(email.getAttribute('href')).toBe(promote.links.em!.compose_url);
    expect(new URL(email.getAttribute('href')!).searchParams.get('body')).toContain(promote.links.em!.share_url);
  });
});
