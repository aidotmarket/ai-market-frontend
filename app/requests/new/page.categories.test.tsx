// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '@/store/auth';
import type { User } from '@/types';
import NewDataRequestPage from './page';

const mocks = vi.hoisted(() => ({
  router: { push: vi.fn(), replace: vi.fn() },
  toast: vi.fn(),
  createDataRequest: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => mocks.router }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({ toast: mocks.toast }) }));
vi.mock('@/api/data-requests', () => ({ createDataRequest: mocks.createDataRequest }));

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 'buyer-1' } as User, isAuthenticated: true, isLoading: false, hydrated: true });
  mocks.createDataRequest.mockResolvedValue({ slug: 'retail-data' });
});
afterEach(cleanup);

it('describes the optional categories input with readable comma-separated examples', () => {
  render(<NewDataRequestPage />);

  const hint = screen.getByText('Optional, comma-separated. Examples include Healthcare, Finance, Technology, Retail, Real estate, Marketing, Government, and Other.');
  expect(hint.classList.contains('text-gray-600')).toBe(true);
  expect(hint.classList.contains('text-gray-400')).toBe(false);
  expect(hint.textContent).not.toContain('real-estate');
  expect(hint.id).toBe('categories-hint');
  expect(screen.getByRole('textbox', { name: 'Categories', description: /Optional, comma-separated/ })
    .getAttribute('aria-describedby')).toBe(hint.id);
});

it.each([
  ['Healthcare, Real estate, Retail', ['healthcare', 'real-estate', 'retail']],
  ['real-estate', ['real-estate']],
  ['Real estate, real-estate', ['real-estate']],
  [' Maritime telemetry , , ', ['Maritime telemetry']],
])('submits the expected categories for %j', async (input, expected) => {
  render(<NewDataRequestPage />);
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Licensed retail sales data' } });
  fireEvent.change(screen.getByLabelText('Categories'), { target: { value: input } });
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));

  await waitFor(() => expect(mocks.router.push).toHaveBeenCalledExactlyOnceWith('/requests/retail-data'));
  expect(mocks.createDataRequest).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    categories: expected,
  }));
});
