// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';
import type { DataRequestDetail, DataRequestResponse, User } from '@/types';
import DataRequestDetailClient from './DataRequestDetailClient';

const mocks = vi.hoisted(() => ({
  auth: {
    user: null as User | null,
    isAuthenticated: false,
    hydrated: true,
    token: null as string | null,
  },
  routerPush: vi.fn(),
  toast: vi.fn(),
  getDataRequest: vi.fn(),
  getRequestThreadSelector: vi.fn(),
  getRequestThreadMessages: vi.fn(),
  getDataRequestResponses: vi.fn(),
  updateDataRequestResponse: vi.fn(),
}));

vi.mock('@/store/auth', () => ({
  useAuthStore: Object.assign(() => mocks.auth, {
    getState: () => mocks.auth,
    subscribe: () => () => {},
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.routerPush }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

vi.mock('@/components/Toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@/api/data-requests', async () => ({
  ...await vi.importActual<typeof import('@/api/data-requests')>('@/api/data-requests'),
  getDataRequest: mocks.getDataRequest,
  getRequestThreadSelector: mocks.getRequestThreadSelector,
  getRequestThreadMessages: mocks.getRequestThreadMessages,
  getDataRequestResponses: mocks.getDataRequestResponses,
  updateDataRequestResponse: mocks.updateDataRequestResponse,
}));

const buyer: User = {
  id: 'buyer-1',
  email: 'buyer@example.com',
  first_name: 'Buyer',
  last_name: null,
  company_name: null,
  role: 'buyer',
  status: 'active',
  created_at: '2026-07-31T00:00:00Z',
  email_verified_at: '2026-07-31T00:00:00Z',
  totp_enabled: false,
  auth_methods: ['password'],
  primary_auth: 'password',
};

const seller: User = {
  ...buyer,
  id: 'seller-1',
  email: 'seller@example.com',
  first_name: 'Seller',
  role: 'seller',
};

function makeRequest(overrides: Partial<DataRequestDetail> = {}): DataRequestDetail {
  return {
    id: 'req-1',
    slug: 'sample-data-request',
    title: 'Sample Data Request',
    description: 'Looking for regional retail point-of-sale data.',
    categories: ['retail'],
    urgency: 'normal',
    price_range_min: 1000,
    price_range_max: 5000,
    currency: 'USD',
    status: 'responses_received',
    response_count: 1,
    buyer_display_name: 'Buyer',
    created_at: '2026-07-31T00:00:00Z',
    updated_at: null,
    format_preferences: ['csv'],
    provenance_requirements: null,
    published_at: '2026-07-31T00:00:00Z',
    buyer_id: buyer.id,
    ...overrides,
  };
}

function makeResponse(overrides: Partial<DataRequestResponse> = {}): DataRequestResponse {
  return {
    id: 'resp-uuid-1234',
    request_id: 'req-1',
    proposal: 'We can supply 12 months of cleaned POS CSV files.',
    proposed_price: 1500,
    proposed_timeline: '7 days',
    timeline: '7 days',
    status: 'submitted',
    created_at: '2026-08-01T00:00:00Z',
    updated_at: null,
    ...overrides,
  };
}

describe('DataRequestDetailClient proposal actions (J3-01 & J3-03)', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    window.history.replaceState({}, '', '/requests/sample-data-request');
    mocks.getRequestThreadSelector.mockResolvedValue({
      side: 'buyer',
      availability: 'enabled',
      threads: [{ response_id: 'resp-uuid-1234', conversation_id: 'conv-1', status: 'open', message_count: 1, last_message_at: null }],
    });
    mocks.getRequestThreadMessages.mockResolvedValue({
      conversation_id: 'conv-1',
      response_id: 'resp-uuid-1234',
      side: 'buyer',
      availability: 'enabled',
      status: 'open',
      items: [],
      has_more: false,
      next_before: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('allows buyer to mark under review and accept proposals and formats thread selector labels', async () => {
    const req = makeRequest();
    const submitted = makeResponse();
    const underReview = makeResponse({ status: 'under_review' });
    const accepted = makeResponse({ status: 'accepted' });

    mocks.auth.user = buyer;
    mocks.auth.isAuthenticated = true;
    mocks.auth.token = 'buyer-token';
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([submitted]);
    mocks.updateDataRequestResponse
      .mockResolvedValueOnce(underReview)
      .mockResolvedValueOnce(accepted);

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);

    const reviewBtn = await screen.findByRole('button', { name: 'Mark Under Review' });
    expect(screen.getByRole('button', { name: 'Accept Proposal' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject Proposal' })).toBeTruthy();

    await waitFor(() => {
      const select = screen.getByLabelText('Response for private conversation') as HTMLSelectElement;
      expect(select.options[1]?.textContent).toBe('Response 1 · $1,500 · 7 days · submitted');
    });

    fireEvent.click(reviewBtn);
    await waitFor(() => {
      expect(mocks.updateDataRequestResponse).toHaveBeenCalledWith('resp-uuid-1234', { status: 'under_review' });
      expect(screen.queryByRole('button', { name: 'Mark Under Review' })).toBeNull();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Accept Proposal' }));
    await waitFor(() => {
      expect(mocks.updateDataRequestResponse).toHaveBeenCalledWith('resp-uuid-1234', { status: 'accepted' });
      expect(screen.queryByRole('button', { name: 'Accept Proposal' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Reject Proposal' })).toBeNull();
    });
  });

  it('allows buyer to reject a proposal', async () => {
    const req = makeRequest();
    const submitted = makeResponse();
    const rejected = makeResponse({ status: 'rejected' });

    mocks.auth.user = buyer;
    mocks.auth.isAuthenticated = true;
    mocks.auth.token = 'buyer-token';
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([submitted]);
    mocks.updateDataRequestResponse.mockResolvedValueOnce(rejected);

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reject Proposal' }));
    await waitFor(() => {
      expect(mocks.updateDataRequestResponse).toHaveBeenCalledWith('resp-uuid-1234', { status: 'rejected' });
      expect(screen.queryByRole('button', { name: 'Reject Proposal' })).toBeNull();
    });
  });

  it('allows seller to edit and withdraw their own submitted quote', async () => {
    const req = makeRequest({ status: 'open' });
    const submitted = makeResponse();
    const updated = makeResponse({
      proposal: 'Updated 24-month POS CSV delivery with schema docs.',
      proposed_price: 2200,
      proposed_timeline: '5 days',
      timeline: '5 days',
    });
    const withdrawn = makeResponse({ ...updated, status: 'withdrawn' });

    mocks.auth.user = seller;
    mocks.auth.isAuthenticated = true;
    mocks.auth.token = 'seller-token';
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([submitted]);
    mocks.getRequestThreadSelector.mockResolvedValue({
      side: 'seller',
      availability: 'enabled',
      threads: [{ response_id: 'resp-uuid-1234', conversation_id: 'conv-1', status: 'open', message_count: 0, last_message_at: null }],
    });
    mocks.updateDataRequestResponse
      .mockResolvedValueOnce(updated)
      .mockResolvedValueOnce(withdrawn);

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit quote' }));
    const receipt = screen.getByRole('status');
    fireEvent.change(within(receipt).getByLabelText('Proposal'), {
      target: { value: 'Updated 24-month POS CSV delivery with schema docs.' },
    });
    fireEvent.change(within(receipt).getByLabelText('Proposed Price (USD)'), {
      target: { value: '2200' },
    });
    fireEvent.change(within(receipt).getByLabelText('Timeline'), {
      target: { value: '5 days' },
    });
    fireEvent.click(within(receipt).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mocks.updateDataRequestResponse).toHaveBeenCalledWith('resp-uuid-1234', {
        proposal: 'Updated 24-month POS CSV delivery with schema docs.',
        proposed_price: 2200,
        proposed_timeline: '5 days',
      });
      expect(screen.getByText('Updated 24-month POS CSV delivery with schema docs.')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Withdraw quote' }));
    await waitFor(() => {
      expect(mocks.updateDataRequestResponse).toHaveBeenCalledWith('resp-uuid-1234', { status: 'withdrawn' });
      expect(screen.queryByRole('button', { name: 'Withdraw quote' })).toBeNull();
    });
  });

  async function openSellerEdit() {
    const req = makeRequest({ status: 'open' });
    mocks.auth.user = seller;
    mocks.auth.isAuthenticated = true;
    mocks.auth.token = 'seller-token';
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse()]);
    mocks.getRequestThreadSelector.mockResolvedValue({
      side: 'seller',
      availability: 'enabled',
      threads: [{ response_id: 'resp-uuid-1234', conversation_id: 'conv-1', status: 'open', message_count: 0, last_message_at: null }],
    });
    const view = render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit quote' }));
    return { view, req, receipt: screen.getByRole('status') };
  }

  it('rejects a negative edited price locally without calling the API (MEDIUM-491-1)', async () => {
    const { receipt } = await openSellerEdit();
    fireEvent.change(within(receipt).getByLabelText('Proposed Price (USD)'), { target: { value: '-5' } });
    fireEvent.click(within(receipt).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Proposed price must be zero or a positive number.')).toBeTruthy();
    expect(mocks.updateDataRequestResponse).not.toHaveBeenCalled();
  });

  it('shows FastAPI 422 array details when saving an edited quote (MEDIUM-491-1)', async () => {
    const { AxiosError } = await import('axios');
    mocks.updateDataRequestResponse.mockRejectedValueOnce(new AxiosError('Unprocessable', 'ERR_BAD_REQUEST', undefined, undefined, {
      status: 422,
      statusText: 'Unprocessable Entity',
      headers: {},
      config: {} as never,
      data: { detail: [{ msg: 'proposal too short' }, { msg: 'timeline invalid' }] },
    }));
    const { receipt } = await openSellerEdit();
    fireEvent.click(within(receipt).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('proposal too short; timeline invalid')).toBeTruthy();
  });

  it('drops a proposal status result that lands after an account switch (MEDIUM-491-1)', async () => {
    const req = makeRequest();
    mocks.auth.user = buyer;
    mocks.auth.isAuthenticated = true;
    mocks.auth.token = 'buyer-token';
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse()]);
    let resolveUpdate: (value: DataRequestResponse) => void = () => {};
    mocks.updateDataRequestResponse.mockReturnValueOnce(new Promise<DataRequestResponse>((resolve) => { resolveUpdate = resolve; }));

    const view = render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept Proposal' }));
    await waitFor(() => expect(mocks.updateDataRequestResponse).toHaveBeenCalledTimes(1));

    // Log out / switch account while the PATCH is in flight.
    mocks.auth.user = { ...buyer, id: 'buyer-2', email: 'other@example.com' };
    mocks.auth.token = 'other-token';
    view.rerender(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    resolveUpdate(makeResponse({ status: 'accepted' }));
    await new Promise((r) => setTimeout(r, 20));

    expect(mocks.toast).not.toHaveBeenCalledWith('Proposal marked accepted.', 'success');
  });
});
