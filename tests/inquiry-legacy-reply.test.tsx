// @vitest-environment jsdom
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import DetailPage from '@/app/dashboard/inquiries/[id]/page';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';

it('legacy reply 401 never replays POST after authentication refresh', async () => {
  const inquiry = '0a000000-0000-4000-8000-000000000003';
  const buyer = 'synthetic-buyer';
  const conversationPath = `/conversations/${inquiry}`;
  const createdAt = '2026-12-01T10:00:00Z';
  const draft = 'Synthetic unsent reply';
  const readback = 'Authorized seller follow-up';
  const replyPosts: unknown[] = [];
  const pollBearers: unknown[] = [];
  const response = (config: InternalAxiosRequestConfig, data: unknown, status = 200) => ({
    config, data, status, statusText: status === 401 ? 'Unauthorized' : 'OK', headers: {},
  });
  const unauthorized = (config: InternalAxiosRequestConfig) => new AxiosError(
    'Synthetic unauthorized response', 'ERR_BAD_REQUEST', config, undefined, response(config, {}, 401),
  );

  vi.useFakeTimers();
  vi.stubEnv('NEXT_PUBLIC_INQUIRY_WEB_REPLY_COMMAND_ENABLED', 'false');
  vi.stubEnv('NEXT_PUBLIC_INQUIRY_PRIVATE_HISTORY_ENABLED', 'false');
  vi.stubGlobal('fetch', () => { throw new Error('Network forbidden'); });
  vi.stubGlobal('XMLHttpRequest', class { constructor() { throw new Error('Network forbidden'); } });
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  const originalAuth = useAuthStore.getState();
  useAuthStore.setState({
    user: { id: buyer, role: 'buyer' } as User,
    token: 'synthetic-expired', isAuthenticated: true, isLoading: false, hydrated: true,
  });

  const refreshTransport = vi.fn(async (config: InternalAxiosRequestConfig) => {
    expect(config.method).toBe('post');
    expect(config.url).toMatch(/\/auth\/refresh$/);
    return response(config, { access_token: 'synthetic-refreshed' });
  });
  const originalRefreshAdapter = axios.defaults.adapter;
  const originalAdapter = api.defaults.adapter;
  axios.defaults.adapter = refreshTransport;
  api.defaults.adapter = async (config) => {
    if (config.method === 'post' && config.url === `${conversationPath}/reply`) {
      replyPosts.push(JSON.parse(config.data));
      if (replyPosts.length === 1) throw unauthorized(config);
      return response(config, { success: true, message_id: 'replayed-reply' });
    }
    if (config.method === 'get' && config.url === conversationPath) {
      return response(config, {
        id: inquiry, buyer_id: buyer, listing_title: 'Synthetic listing', status: 'awaiting_seller',
        messages: [{ id: 'earlier-reply', inquiry_id: inquiry, role: 'buyer', content: 'Earlier reply', created_at: createdAt }],
      });
    }
    if (config.method === 'get' && config.url === `${conversationPath}/poll`) {
      const bearer = config.headers.get('Authorization');
      pollBearers.push(bearer);
      if (bearer !== 'Bearer synthetic-refreshed') throw unauthorized(config);
      return response(config, {
        new_messages: [{ id: 'seller-follow-up', inquiry_id: inquiry, role: 'seller', content: readback, created_at: '2026-12-01T10:01:00Z' }],
        inquiry_status: 'awaiting_seller', has_more: false,
      });
    }
    throw new Error(`Unexpected synthetic request: ${config.method} ${config.url}`);
  };

  try {
    const params = Promise.resolve({ id: inquiry });
    await act(async () => { render(<Suspense><DetailPage params={params} /></Suspense>); });
    const input = screen.getByRole<HTMLInputElement>('textbox');
    const reply = screen.getByRole<HTMLButtonElement>('button', { name: 'Reply' });
    await act(async () => { fireEvent.change(input, { target: { value: draft } }); });
    expect(replyPosts).toHaveLength(0);
    await act(async () => { fireEvent.click(reply); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });

    expect(replyPosts).toEqual([{ content: draft, role: 'buyer' }]);
    expect(input.value).toBe(draft);
    expect(reply.disabled).toBe(false);
    expect(refreshTransport).toHaveBeenCalledTimes(1);
    expect(pollBearers).toEqual(['Bearer synthetic-expired', 'Bearer synthetic-refreshed']);
    expect(screen.getByText(readback)).toBeTruthy();
  } finally {
    cleanup();
    axios.defaults.adapter = originalRefreshAdapter;
    api.defaults.adapter = originalAdapter;
    useAuthStore.setState(originalAuth);
    if (originalScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScroll);
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
