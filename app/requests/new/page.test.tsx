// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import fixture from '@/tests/fixtures/buyer-request-anonymization-chunk1.json';
import { AxiosError } from 'axios';
import { resumeAuthContinuation } from '@/lib/aim-data-continuation';
import { readRequestPrefillTarget, requestPrefillHref } from '@/lib/request-prefill';
import NewDataRequestPage from './page';
import type { User } from '@/types';

const mocks = vi.hoisted(() => ({ router: { push: vi.fn(), replace: vi.fn() }, toast: vi.fn(), createDataRequest: vi.fn(), publishDataRequest: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/api/data-requests', () => ({ createDataRequest: mocks.createDataRequest, publishDataRequest: mocks.publishDataRequest }));
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  window.history.replaceState(null, '', '/requests/new');
  useAuthStore.setState({ user: null, isAuthenticated: false, isLoading: false, hydrated: true });
});
afterEach(cleanup);

it('replaces the signed-out URL after auth resolves and the invitation is committed', () => {
  useAuthStore.setState({ hydrated: false, isLoading: true });
  const { container } = render(<NewDataRequestPage />);
  expect(container.querySelector('.animate-spin')).not.toBeNull();
  expect(mocks.router.replace).not.toHaveBeenCalled();

  mocks.router.replace.mockImplementationOnce(() => {
    const link = screen.getByRole('link', { name: 'Sign in to post your request' });
    expect(link.closest('noscript')).toBeNull();
    expect(link.getAttribute('href')).toBe('/login?redirect=%2Frequests%2Fnew');
  });
  act(() => useAuthStore.setState({ hydrated: true, isLoading: false }));

  expect(screen.getByRole('heading', { name: 'Post a data request' })).toBeTruthy();
  expect(container.querySelector('.animate-spin')).toBeNull();
  expect(screen.getByText("Tell sellers what data you need. It's free, and sellers who have it come to you.")).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Create a free account' }).getAttribute('href')).toBe('/register?redirect=%2Frequests%2Fnew');
  expect(mocks.router.replace).toHaveBeenCalledExactlyOnceWith('/login?redirect=%2Frequests%2Fnew');
  expect(mocks.router.push).not.toHaveBeenCalled();
  expect(mocks.createDataRequest).not.toHaveBeenCalled();
});

it('includes the invitation links without a spinner in the server response for visitors without JavaScript', () => {
  const html = renderToString(<NewDataRequestPage />);
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html');
  const links = Array.from(doc.querySelectorAll('noscript a'), (link) => [link.textContent, link.getAttribute('href')]);

  expect(links).toEqual([
    ['Sign in to post your request', '/login?redirect=%2Frequests%2Fnew'],
    ['Create a free account', '/register?redirect=%2Frequests%2Fnew'],
  ]);
  expect(doc.querySelector('.animate-spin')).toBeNull();
  expect(mocks.router.replace).not.toHaveBeenCalled();
  expect(mocks.router.push).not.toHaveBeenCalled();
});

it('explains draft review and confirms a saved draft with the existing detail destination', async () => {
  useAuthStore.setState({ user: { id: 'buyer-1' } as User, isAuthenticated: true });
  mocks.createDataRequest.mockResolvedValue({ slug: 'retail-data' });
  render(<NewDataRequestPage />);
  expect(screen.getByRole('heading', { name: 'Post a data request' })).toBeTruthy();
  expect(screen.getByText('Describe the data you need. We save it as a draft so you can review it before it goes live.')).toBeTruthy();
  expect(screen.getByLabelText('Where the data must come from (optional)')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Licensed retail sales data' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  expect(screen.getByRole('button', { name: 'Saving draft' })).toHaveProperty('disabled', true);
  await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith("Saved as a draft. Review it and publish when you're ready.", 'success'));
  expect(mocks.router.push).toHaveBeenCalledExactlyOnceWith('/requests/retail-data');
  expect(mocks.createDataRequest).toHaveBeenCalledOnce();
  expect(mocks.publishDataRequest).not.toHaveBeenCalled();
});

it('continues the shared gated draft by ID while its serving slug is null', async () => {
  useAuthStore.setState({ user: { id: 'buyer-1' } as User, isAuthenticated: true });
  const id = '00000000-0000-4000-8000-000000000001';
  mocks.createDataRequest.mockResolvedValue({ id, ...fixture.draft });
  render(<NewDataRequestPage />);
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: fixture.create.description } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(mocks.router.push).toHaveBeenCalledExactlyOnceWith(`/requests/${id}`));
});

it('consumes lidar once, explains the minimum, and only saves after explicit editing and submission', async () => {
  window.history.replaceState({ visit: 1 }, '', '/requests/new#q=lidar');
  useAuthStore.setState({ hydrated: false, isLoading: true });
  const view = render(<NewDataRequestPage />);
  expect(window.location.hash).toBe('');
  act(() => useAuthStore.setState({
    user: { id: 'buyer-1' } as User, isAuthenticated: true, hydrated: true, isLoading: false,
  }));
  const description = screen.getByRole('textbox', { name: 'Description', description: /at least 20 characters/ });
  const save = screen.getByRole('button', { name: 'Save draft' });
  expect(description).toHaveProperty('value', 'lidar');
  expect(screen.queryByLabelText('Title')).toBeNull();
  expect(screen.getByLabelText('Categories')).toHaveProperty('value', '');
  expect(window.location.hash).toBe('');
  expect(window.history.state).toEqual({ visit: 1 });
  expect(save).toHaveProperty('disabled', true);
  fireEvent.submit(description.closest('form')!);
  fireEvent.change(description, { target: { value: '  ' + '🚀'.repeat(19) + '  ' } });
  expect(save).toHaveProperty('disabled', true);
  expect(mocks.createDataRequest).not.toHaveBeenCalled();
  fireEvent.change(description, { target: { value: '  LiDAR scans for coastal erosion  ' } });
  act(() => useAuthStore.setState({ user: { id: 'buyer-1' } as User }));
  view.rerender(<NewDataRequestPage />);
  expect(description).toHaveProperty('value', '  LiDAR scans for coastal erosion  ');
  mocks.createDataRequest.mockResolvedValue({ slug: 'private' });
  fireEvent.click(save);
  await waitFor(() => expect(mocks.router.push).toHaveBeenCalledWith('/requests/private'));
  expect(mocks.createDataRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    description: 'LiDAR scans for coastal erosion',
  }));
  expect(mocks.createDataRequest.mock.calls[0][0]).not.toHaveProperty('title');
  expect(mocks.publishDataRequest).not.toHaveBeenCalled();
});

it('scrubs same-document request fragments and preserves any manual description edits', () => {
  useAuthStore.setState({ user: { id: 'buyer-1' } as User, isAuthenticated: true });
  render(<NewDataRequestPage />);
  const description = screen.getByLabelText('Description');
  const hashChange = (hash: string) => act(() => {
    window.history.replaceState({ visit: 2 }, '', '/requests/new' + hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });

  hashChange('#q=lidar');
  expect(description).toHaveProperty('value', 'lidar');
  expect(window.location.hash).toBe('');
  expect(window.history.state).toEqual({ visit: 2 });

  fireEvent.change(description, { target: { value: 'My edited request' } });
  hashChange('#q=another-query');
  expect(description).toHaveProperty('value', 'My edited request');
  expect(window.location.hash).toBe('');
  expect(mocks.createDataRequest).not.toHaveBeenCalled();
});

it.each([
  ['#q=%3Cimg%20src%3Dx%3E%20%252F%26%3D%23', '<img src=x> %2F&=#'],
  ['#q=LiDAR%00%09%20for%7FMaps', 'LiDAR for Maps'],
  ['#q=%E0%A4%A', ''],
  ['#q=one&q=two', ''],
  ['#q=' + 'x'.repeat(193), ''],
  ['#q=%00%20', ''],
])('treats the fragment %s as bounded text and clears it', (hash, value) => {
  window.history.replaceState({}, '', '/requests/new' + hash);
  useAuthStore.setState({ user: { id: 'buyer-1' } as User, isAuthenticated: true });
  const view = render(<NewDataRequestPage />);
  expect(screen.getByLabelText('Description')).toHaveProperty('value', value);
  expect(view.container.querySelector('img')).toBeNull();
  expect(window.location.hash).toBe('');
  expect(mocks.createDataRequest).not.toHaveBeenCalled();
  expect(mocks.publishDataRequest).not.toHaveBeenCalled();
  act(() => useAuthStore.setState({ user: { id: 'buyer-2' } as User }));
  expect(screen.getByLabelText('Description')).toHaveProperty('value', '');
});

it.each([
  'satellite imagery for agriculture',
  `"quoted" & 'single' rows`,
  'a=b&c=d #tag ?x=1',
  '95% coverage, 100%25 sure',
  'Données météo 東京 данные',
])('keeps the search text in the sign-in and sign-up return as a same-site #q= fragment: %s (J3-04)', (query) => {
  window.history.replaceState(null, '', requestPrefillHref(query));
  render(<NewDataRequestPage />);
  expect(screen.getByText(query)).toBeTruthy();
  expect(screen.getByText("After you sign in, we'll start your draft with what you searched for:")).toBeTruthy();

  for (const [name, path] of [['Sign in to post your request', '/login'], ['Create a free account', '/register']]) {
    const href = new URL(screen.getByRole('link', { name }).getAttribute('href')!, 'https://ai.market');
    expect(href.origin + href.pathname).toBe(`https://ai.market${path}`);
    expect([...href.searchParams.keys()]).toEqual(['redirect']);
    expect(href.hash).toBe('');
    const redirect = href.searchParams.get('redirect')!;
    expect(redirect).toBe(requestPrefillHref(query));
    // The login page returns exactly this target, and the form reads the original text back.
    const landed = resumeAuthContinuation(redirect, '/listings');
    expect(landed).toBe(redirect);
    expect(readRequestPrefillTarget(landed)).toBe(query);
  }
  expect(mocks.router.replace).not.toHaveBeenCalled();
});

function axiosFailure(status: number, data: unknown) {
  const err = new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
    status, statusText: '', headers: {}, config: {} as never, data,
  });
  err.stack = 'AxiosError: Request failed\n    at settle (internal/server.py:42)';
  return err;
}

const serverDetails = [
  { detail: 'Email verification required to create a data request' },
  { detail: [{ type: 'value_error', loc: ['body', 'price_range_max'], msg: 'Input should be greater than 0' }] },
  { detail: { error: 'internal_code', message: 'Traceback (most recent call last): body.categories' } },
  'Daily data request limit reached. Try again after midnight UTC.',
];

it.each([
  [403, 'Confirm your email address with the link we sent you, then save your draft again. If it\'s already confirmed, contact ai.market support.'],
  [422, 'Some details weren\'t accepted. Check the description, categories and budget, then save your draft again.'],
  [429, 'You\'ve reached the limit for new data requests. Your details are still here, so save your draft again later.'],
  [500, 'Could not save your draft. Try again.'],
  [409, 'Could not save your draft. Try again.'],
  [undefined, 'Could not save your draft. Try again.'],
])('shows a customer sentence, never server text, when saving fails with %s (J3-04)', async (status, message) => {
  for (const flag of ['true', 'false']) {
    for (const data of serverDetails) {
      cleanup();
      mocks.toast.mockClear();
      vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', flag);
      useAuthStore.setState({ user: { id: 'buyer-1' } as User, isAuthenticated: true });
      mocks.createDataRequest.mockRejectedValueOnce(status === undefined ? new Error('Network Error at fetch.js:1') : axiosFailure(status, data));
      render(<NewDataRequestPage />);
      fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Licensed agricultural yield data for 2024' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
      await waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(message, 'error'));
      expect(screen.getByRole('button', { name: 'Save draft' })).toHaveProperty('disabled', false);
      expect(screen.getByLabelText('Description')).toHaveProperty('value', 'Licensed agricultural yield data for 2024');
      expect(message).not.toMatch(/verification required|price_range|body\.|Traceback|internal|midnight|Network|\.py|\.js|\d{3}/);
    }
  }
  vi.unstubAllEnvs();
});
