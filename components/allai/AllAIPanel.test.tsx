// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  context: {
    isOpen: true,
    close: vi.fn(),
    messages: [] as never[],
    isStreaming: false,
    sendMessage: vi.fn(),
    locale: 'en' as 'en' | 'es' | 'zh-Hans',
    setLocale: vi.fn(),
    anonymousSurfaceActive: true,
    anonymousAvailable: true,
    page: '/',
  },
}));

vi.mock('./AllAIContext', () => ({ useAllAI: () => mocks.context }));
vi.mock('./WizardAllAIBridge', () => ({ useWizardBridge: () => null }));

import AllAIPanel from './AllAIPanel';

describe('AllAIPanel accessibility and locale boundary', () => {
  beforeEach(() => {
    mocks.context.close.mockReset();
    mocks.context.setLocale.mockReset();
    mocks.context.locale = 'en';
    mocks.context.anonymousSurfaceActive = true;
    mocks.context.messages = [];
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  });

  afterEach(cleanup);

  it('uses explicit Markdown link titles and preserves descriptive links', () => {
    const listing = 'https://ai.market/listings/seller-8be0c6c7-fc0b-46aa-b643-297190e07dd9';
    const untitled = 'https://ai.market/listings/other-listing';
    const titledLink = 'https://ai.market/listings/listing-with-link-title';
    const labelled = 'https://ai.market/listings/already-labelled';
    const differentListing = 'https://ai.market/listings/different-listing';
    const external = 'https://example.org/listings/retail';
    mocks.context.messages = [{
      id: 'listings', role: 'assistant', timestamp: 1,
      content: [
        'Seasonal retail sales', '1.234,50 EUR', listing,
        `<${untitled}>`,
        `[${titledLink}](${titledLink} "Consumer transactions")`,
        `[Explore inventory](${labelled})`,
        `[${differentListing}](${labelled} "Inventory")`,
        `<${external}>`,
      ].join('\n\n'),
    }] as never[];

    render(<AllAIPanel />);

    const history = within(screen.getByRole('log', { name: 'Conversation history' }));
    expect(history.getAllByRole('link', { name: 'View listing' }).map((link) => link.getAttribute('href')))
      .toEqual([listing, untitled, labelled]);
    for (const [name, href] of [
      ['Consumer transactions', titledLink],
      ['Explore inventory', labelled],
      [external, external],
    ]) {
      expect(history.getByRole('link', { name }).getAttribute('href')).toBe(href);
    }
  });

  it('autolinks unbracketed listing URLs on their own line and inline', () => {
    const standalone = 'https://ai.market/listings/retail';
    const inline = 'https://ai.market/l/weekly?version=v2';
    const inCode = 'https://ai.market/listings/example';
    const external = 'https://example.org/listings/retail';
    const externalRedirect = `https://example.org/redirect?next=${standalone}`;
    mocks.context.messages = [{
      id: 'bare-listings', role: 'assistant', timestamp: 1,
      content: [
        standalone,
        `See **Weekly retail** (${inline}), then compare results.`,
        `Use \`${inCode}\` as an example URL.`,
        `External links stay as text: ${external} and ${externalRedirect}.`,
      ].join('\n\n'),
    }] as never[];

    render(<AllAIPanel />);

    const history = within(screen.getByRole('log', { name: 'Conversation history' }));
    const [primary, secondary] = history.getAllByRole('link', { name: 'View listing' });
    expect(primary.getAttribute('href')).toBe(standalone);
    expect(primary.closest('p')?.textContent).toBe('View listing');
    expect(secondary.getAttribute('href')).toBe(inline);
    expect(secondary.nextSibling?.textContent).toBe('), then compare results.');
    expect(history.getByText(inCode).tagName).toBe('CODE');
    expect(history.getByText(`External links stay as text: ${external} and ${externalRedirect}.`)).toBeTruthy();
    expect(history.getAllByRole('link')).toEqual([primary, secondary]);
  });

  it.each(['plain-text URL', 'Markdown autolink'])('uses a neutral label for a %s near another listing title', (format) => {
    const listing = 'https://ai.market/listings/weekly-retail';
    const url = format === 'Markdown autolink' ? `<${listing}>` : listing;
    mocks.context.messages = [{
      id: 'alternate-listing', role: 'assistant', timestamp: 1,
      content: `**Monthly sales** is unavailable. Try ${url} instead.`,
    }] as never[];

    render(<AllAIPanel />);

    const history = within(screen.getByRole('log', { name: 'Conversation history' }));
    const link = history.getByRole('link', { name: 'View listing' });
    expect(link.getAttribute('href')).toBe(listing);
    expect(link.closest('p')?.textContent).toBe('Monthly sales is unavailable. Try View listing instead.');
  });

  it('names allAI in the seller workspace introduction', () => {
    mocks.context.anonymousSurfaceActive = false;
    mocks.context.page = '/dashboard/seller-workspace';
    render(<AllAIPanel />);
    expect(screen.getByText('I’m allAI, here to help throughout your seller journey. Ask me about setting up storage, choosing what to sell, or preparing your listing.')).toBeTruthy();
    mocks.context.page = '/';
  });

  it('opens as a labelled dialog and moves focus to the input', async () => {
    render(<AllAIPanel />);

    const dialog = screen.getByRole('dialog', { name: 'allAI · AI assistant' });
    expect(dialog.getAttribute('id')).toBe('allai-assistant-dialog');
    expect(screen.getByRole('combobox', { name: 'Language' })).not.toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByPlaceholderText('Ask allAI anything…'))
    );
  });

  it.each([390, 1024])('names the scrollable message history at %s pixels', (width) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    mocks.context.messages = [
      { id: 'question-1', role: 'user', content: 'Earlier question', timestamp: 1 },
      { id: 'answer-1', role: 'assistant', content: 'Current answer', timestamp: 2 },
    ] as never[];
    const view = render(<AllAIPanel />);

    const history = screen.getByRole('log', { name: 'Conversation history' });
    expect(history.classList.contains('overflow-y-auto')).toBe(true);
    expect(history.getAttribute('aria-live')).toBe('polite');
    expect(within(history).getByText('Earlier question')).not.toBeNull();
    expect(within(history).getByText('Current answer')).not.toBeNull();

    Object.defineProperty(history, 'scrollHeight', { configurable: true, value: 600 });
    history.scrollTop = 0;
    mocks.context.messages = [
      ...mocks.context.messages,
      { id: 'answer-2', role: 'assistant', content: 'Latest answer', timestamp: 3 },
    ] as never[];
    view.rerender(<AllAIPanel />);

    expect(screen.getByRole('log', { name: 'Conversation history' })).toBe(history);
    expect(within(history).getByText('Latest answer')).not.toBeNull();
    expect(history.scrollTop).toBe(600);
  });

  it('renders a 390 pixel viewport as a mobile dialog whose history and bubbles shrink to fit', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    mocks.context.messages = [
      { id: 'question-1', role: 'user', content: 'https://ai.market/listings/a-very-long-unbroken-listing-slug', timestamp: 1 },
    ] as never[];
    render(<AllAIPanel />);

    expect(screen.getByRole('dialog').getAttribute('aria-modal')).toBe('true');
    const history = screen.getByRole('log', { name: 'Conversation history' });
    expect(history.classList.contains('overflow-x-hidden')).toBe(true);
    expect(history.classList.contains('min-w-0')).toBe(true);
    const bubble = within(history).getByText('https://ai.market/listings/a-very-long-unbroken-listing-slug');
    expect(bubble.classList.contains('min-w-0')).toBe(true);
  });

  it.each([
    { width: 390, click: {}, calls: 1 },
    { width: 390, click: { ctrlKey: true }, calls: 0 },
    { width: 390, click: { metaKey: true }, calls: 0 },
    { width: 1024, click: {}, calls: 0 },
  ])('calls close $calls times for a search link click at $width px with $click', ({ width, click, calls }) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    mocks.context.messages = [{
      id: 'fallback', role: 'assistant', timestamp: 1, content: 'Try searching',
      fallbackDestinations: { search: '/search?q=datasets', request: '/requests/new' },
    }] as never[];
    render(<AllAIPanel />);

    const link = screen.getByRole('link', { name: 'Search listings directly' });
    // Simulate Next.js intercepting navigation before the click reaches the dialog.
    link.addEventListener('click', event => event.preventDefault());
    fireEvent.click(link, click);
    expect(mocks.context.close).toHaveBeenCalledTimes(calls);
  });

  it('keeps the mobile dialog open when a Markdown listing link opens a new tab', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    mocks.context.messages = [{
      id: 'listing', role: 'assistant', timestamp: 1, content: 'https://ai.market/listings/retail',
    }] as never[];
    render(<AllAIPanel />);

    const link = screen.getByRole('link', { name: 'View listing' });
    expect(link.getAttribute('target')).toBe('_blank');
    fireEvent.click(link);
    expect(mocks.context.close).not.toHaveBeenCalled();
  });

  it('closes on Escape', () => {
    render(<AllAIPanel />);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(mocks.context.close).toHaveBeenCalledOnce();
  });

  it('exposes the existing locale selector in the legacy panel', () => {
    mocks.context.anonymousSurfaceActive = false;
    render(<AllAIPanel />);
    expect(screen.getByRole('dialog', { name: 'allAI' })).not.toBeNull();
    expect(screen.getByRole('combobox', { name: 'Language' })).not.toBeNull();
    expect(screen.getByPlaceholderText('Ask allAI anything…')).not.toBeNull();
  });

  it.each([390, 1024])('keeps the localized selector usable at %s pixels', (width) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    mocks.context.anonymousSurfaceActive = false;
    mocks.context.locale = 'es';
    const view = render(<AllAIPanel />);
    const selector = screen.getByRole('combobox', { name: 'Idioma' });
    expect(screen.getAllByRole('option').map((item) => item.textContent)).toEqual(['English', 'Español', '简体中文']);
    fireEvent.mouseDown(selector);
    expect(document.body.style.cursor).not.toBe('grabbing');
    fireEvent.change(selector, { target: { value: 'zh-Hans' } });
    expect(mocks.context.setLocale).toHaveBeenCalledWith('zh-Hans');
    mocks.context.locale = 'zh-Hans';
    view.rerender(<AllAIPanel />);
    expect(screen.getByRole('combobox', { name: '语言' })).not.toBeNull();
    expect(screen.getByRole('button', { name: '关闭 allAI · AI 助手' })).not.toBeNull();
  });

  it('exposes validated revision provenance in the rendered answer', () => {
    mocks.context.messages = [{
      id: 'answer-1',
      role: 'assistant',
      content: 'Validated answer',
      timestamp: 1,
      factRevisionSet: 'a'.repeat(64),
    }] as never[];
    render(<AllAIPanel />);

    expect(screen.getByText('Validated answer').closest('[data-fact-revision-set]')?.getAttribute(
      'data-fact-revision-set'
    )).toBe('a'.repeat(64));
  });
});
