// @vitest-environment jsdom
import type { InternalAxiosRequestConfig } from 'axios';
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import DetailPage from '@/app/dashboard/inquiries/[id]/page';
import { useAuthStore } from '@/store/auth';
import type { ConversationStatus, User } from '@/types';

const inquiry = '3f2c8a51-9b7e-4d10-a6c2-5e8f0b1d7a94';
const buyer = 'synthetic-buyer';
const path = `/conversations/${inquiry}`;
const originalAdapter = api.defaults.adapter;
const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
const originalFocus = HTMLElement.prototype.focus;
const originalViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');

let status: ConversationStatus;
let buyerId: string | null;
let pollMessages: { id: string; content: string }[];
let release: () => void;
let gate: Promise<void>;
let reads: number;
const scrollIntoView = vi.fn();
const focusCalls: { element: Element; options?: FocusOptions }[] = [];

const message = (id: string, content: string, created_at: string, role = 'seller') => ({ id, inquiry_id: inquiry, role, content, created_at });

beforeEach(() => {
  status = 'awaiting_buyer';
  buyerId = buyer;
  pollMessages = [];
  reads = 0;
  gate = new Promise((resolve) => { release = resolve; });
  scrollIntoView.mockClear();
  focusCalls.length = 0;
  vi.stubEnv('NEXT_PUBLIC_INQUIRY_WEB_REPLY_COMMAND_ENABLED', 'false');
  vi.stubEnv('NEXT_PUBLIC_INQUIRY_PRIVATE_HISTORY_ENABLED', 'false');
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView });
  HTMLElement.prototype.focus = function focus(this: HTMLElement, options?: FocusOptions) {
    focusCalls.push({ element: this, options });
    return originalFocus.call(this, options);
  };
  useAuthStore.setState({
    user: { id: buyer, role: 'buyer' } as User, token: 'synthetic-token',
    isAuthenticated: true, isLoading: false, hydrated: true, pendingTwoFactor: null,
  });
  api.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const respond = (data: unknown) => ({ config, data, status: 200, statusText: 'OK', headers: {} });
    if (config.method === 'get' && config.url === path) {
      reads += 1;
      await gate;
      return respond({
        id: inquiry, buyer_id: buyerId, seller_id: 'synthetic-seller', listing_title: 'Synthetic listing', status,
        created_at: '2026-12-01T09:00:00Z',
        messages: [message('first', 'Do you have 2025 data?', '2026-12-01T10:00:00Z', 'buyer'),
          message('last', 'Yes, through December.', '2026-12-01T10:05:00Z')],
      });
    }
    if (config.method === 'get' && config.url === `${path}/poll`) {
      const fresh = pollMessages.splice(0).map(({ id, content }) => message(id, content, '2026-12-01T10:10:00Z'));
      return respond({ new_messages: fresh, inquiry_status: status, has_more: false });
    }
    if (config.method === 'post' && config.url === `${path}/reply`) return respond({ success: true, message_id: 'sent-reply' });
    throw new Error(`Unexpected synthetic request: ${config.method} ${config.url}`);
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  api.defaults.adapter = originalAdapter;
  HTMLElement.prototype.focus = originalFocus;
  if (originalScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScroll);
  else delete (Element.prototype as Partial<Element>).scrollIntoView;
  if (originalViewport) Object.defineProperty(window, 'visualViewport', originalViewport);
  else Reflect.deleteProperty(window, 'visualViewport');
});

async function openThread(extra?: React.ReactNode) {
  const params = Promise.resolve({ id: inquiry });
  await act(async () => { render(<Suspense>{extra}<DetailPage params={params} /></Suspense>); });
}

async function finishLoading() {
  await act(async () => { release(); });
  return screen.findByPlaceholderText<HTMLInputElement>(/Reply as/);
}

const replyFocusCalls = (input: HTMLInputElement) => focusCalls.filter(({ element }) => element === input);

it('puts the cursor in the reply box once the thread has loaded, without scrolling on focus', async () => {
  await openThread();
  expect(document.activeElement).toBe(document.body);
  const input = await finishLoading();
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(replyFocusCalls(input)).toEqual([{ element: input, options: { preventScroll: true } }]);
  expect(screen.getByText('Yes, through December.')).toBeTruthy();
});

it('does not focus again after a data refresh or after sending', async () => {
  await openThread();
  const input = await finishLoading();
  await waitFor(() => expect(document.activeElement).toBe(input));
  act(() => input.blur());

  pollMessages.push({ id: 'poll', content: 'Polled seller follow-up' });
  await screen.findByText('Polled seller follow-up', undefined, { timeout: 4000 });
  expect(document.activeElement).not.toBe(input);

  fireEvent.change(input, { target: { value: 'Thanks, sending.' } });
  act(() => input.blur());
  const readsBeforeSend = reads;
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  await waitFor(() => expect(reads).toBe(readsBeforeSend + 1));
  await waitFor(() => expect(input.value).toBe(''));
  expect(document.activeElement).not.toBe(input);
  expect(replyFocusCalls(input)).toHaveLength(1);
});

it('does not take focus from another field the person is already using', async () => {
  await openThread(<textarea aria-label="Notes" />);
  const notes = screen.getByLabelText<HTMLTextAreaElement>('Notes');
  act(() => notes.focus());
  const input = await finishLoading();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(document.activeElement).toBe(notes);
  expect(replyFocusCalls(input)).toHaveLength(0);
});

it.each([
  ['a button in an open dialog', <div role="dialog" aria-modal="true" aria-label="Assistant" key="d"><button>Close assistant</button></div>, 'Close assistant'],
  ['a link in the sidebar', <a href="#help" key="l">Help</a>, 'Help'],
  ['a plain button', <button key="b">Filter</button>, 'Filter'],
] as const)('does not take focus from %s', async (_, extra, name) => {
  await openThread(extra);
  const held = screen.getByText(name) as HTMLElement;
  act(() => held.focus());
  const input = await finishLoading();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(document.activeElement).toBe(held);
  expect(replyFocusCalls(input)).toHaveLength(0);
});

it('gives the reply box a name for screen readers', async () => {
  await openThread();
  const input = await finishLoading();
  expect(screen.getByRole('textbox', { name: 'Reply to this inquiry' })).toBe(input);
});

it.each(['closed', 'resolved'] as const)('does nothing when the thread is %s', async (closed) => {
  status = closed;
  await openThread();
  const input = await finishLoading();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(document.activeElement).toBe(document.body);
  expect(replyFocusCalls(input)).toHaveLength(0);
});

it('does nothing when the viewer may only read the thread', async () => {
  buyerId = 'another-buyer';
  await openThread();
  const input = await finishLoading();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(document.activeElement).toBe(document.body);
  expect(replyFocusCalls(input)).toHaveLength(0);
});

it('on a phone keeps the last message and the reply box in view after focusing', async () => {
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 640 });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  let inputTop = 700; // Below the fold until the page scrolls.
  vi.spyOn(HTMLInputElement.prototype, 'getBoundingClientRect')
    .mockImplementation(() => ({ top: inputTop, bottom: inputTop + 40 }) as DOMRect);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1200);

  await openThread();
  const input = await finishLoading();
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(replyFocusCalls(input)).toEqual([{ element: input, options: { preventScroll: true } }]);
  const list = screen.getByText('Yes, through December.').closest('.overflow-y-auto') as HTMLElement;
  expect(list.scrollTop).toBe(1200);
  const inputScrolls = () => scrollIntoView.mock.contexts.filter((element) => element === input);
  expect(inputScrolls()).toHaveLength(1);
  expect(scrollIntoView.mock.calls[scrollIntoView.mock.contexts.indexOf(input)]).toEqual([{ block: 'end', inline: 'nearest' }]);

  // In view now: no further jump. The keyboard then shrinks the visible area over the box.
  inputTop = 560;
  viewport.height = 640;
  act(() => { viewport.dispatchEvent(new Event('resize')); });
  expect(inputScrolls()).toHaveLength(1);
  viewport.height = 360;
  act(() => { viewport.dispatchEvent(new Event('resize')); });
  expect(inputScrolls()).toHaveLength(2);
});

it('does not scroll the page when the reply box is already visible', async () => {
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: Object.assign(new EventTarget(), { offsetTop: 0, height: 800 }) });
  vi.spyOn(HTMLInputElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 500, bottom: 540 } as DOMRect);
  await openThread();
  const input = await finishLoading();
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(scrollIntoView.mock.contexts).not.toContain(input);
});
