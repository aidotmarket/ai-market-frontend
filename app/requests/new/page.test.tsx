// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import fixture from '@/tests/fixtures/buyer-request-anonymization-chunk1.json';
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

it('preserves #q= fragment across Sign-In and Sign-Up redirect links for signed-out guests (J3-04)', () => {
  window.history.replaceState({}, '', '/requests/new#q=satellite%20imagery%20for%20agriculture');
  useAuthStore.setState({ user: null, isAuthenticated: false, hydrated: true, isLoading: false });
  render(<NewDataRequestPage />);

  const signIn = screen.getByRole('link', { name: 'Sign in to post your request' });
  const signUp = screen.getByRole('link', { name: 'Create a free account' });
  const expectedRedirect = encodeURIComponent('/requests/new#q=satellite%20imagery%20for%20agriculture');
  expect(signIn.getAttribute('href')).toBe(`/login?redirect=${expectedRedirect}`);
  expect(signUp.getAttribute('href')).toBe(`/register?redirect=${expectedRedirect}`);
  expect(screen.getByText('satellite imagery for agriculture')).toBeTruthy();
  expect(mocks.router.replace).not.toHaveBeenCalled();
});

it('surfaces actionable API error details even when anonymization flag is enabled (J3-04)', async () => {
  vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', 'true');
  useAuthStore.setState({ user: { id: 'buyer-1' } as User, isAuthenticated: true });
  const { AxiosError } = await import('axios');
  const err = new AxiosError('Forbidden', 'ERR_BAD_REQUEST', undefined, undefined, {
    status: 403,
    statusText: 'Forbidden',
    headers: {},
    config: {} as never,
    data: { detail: 'Verify your email address before posting a data request.' },
  });
  mocks.createDataRequest.mockRejectedValueOnce(err);

  render(<NewDataRequestPage />);
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: 'Looking for verified agricultural yield datasets for 2024.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

  await waitFor(() =>
    expect(mocks.toast).toHaveBeenCalledWith('Verify your email address before posting a data request.', 'error'),
  );
  vi.unstubAllEnvs();
});
