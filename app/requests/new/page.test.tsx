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
  expect(screen.getByRole('link', { name: 'Create a free account' }).getAttribute('href')).toBe('/register');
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
    ['Create a free account', '/register'],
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
