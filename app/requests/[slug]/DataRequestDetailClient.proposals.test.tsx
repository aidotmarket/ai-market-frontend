// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';
import type { DataRequestDetail, DataRequestResponse, DataRequestStatus, User } from '@/types';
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

const PROPOSAL_GUIDANCE = 'Enter 20 to 5,000 characters for the proposal, excluding leading and trailing whitespace.';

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

  function signIn(user: User, token: string) {
    mocks.auth.user = user;
    mocks.auth.isAuthenticated = true;
    mocks.auth.token = token;
  }

  async function axiosFailure(status: number | undefined, detail?: unknown) {
    const { AxiosError } = await import('axios');
    return new AxiosError('Request failed', status ? 'ERR_BAD_REQUEST' : 'ERR_NETWORK', undefined, undefined, status === undefined ? undefined : {
      status,
      statusText: '',
      headers: {},
      config: {} as never,
      data: { detail },
    });
  }

  function useSellerThread() {
    mocks.getRequestThreadSelector.mockResolvedValue({
      side: 'seller',
      availability: 'enabled',
      threads: [{ response_id: 'resp-uuid-1234', conversation_id: 'conv-1', status: 'open', message_count: 0, last_message_at: null }],
    });
  }

  it('lets the buyer accept only after marking a quote under review and confirming', async () => {
    const req = makeRequest();
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse()]);
    mocks.updateDataRequestResponse
      .mockResolvedValueOnce(makeResponse({ status: 'under_review' }))
      .mockResolvedValueOnce(makeResponse({ status: 'accepted' }));

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);

    const reviewBtn = await screen.findByRole('button', { name: 'Mark under review' });
    // The service allows accept and reject only from under review.
    expect(screen.queryByRole('button', { name: 'Accept quote' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject quote' })).toBeNull();
    expect(screen.getByText('To accept or reject this quote, mark it under review first. The supplier then can no longer edit or withdraw it.')).toBeTruthy();
    await waitFor(() => {
      const select = screen.getByLabelText('Response for private conversation') as HTMLSelectElement;
      expect(select.options[1]?.textContent).toBe('Response 1 · $1,500 · 7 days · Submitted');
    });

    fireEvent.click(reviewBtn);
    await screen.findByRole('button', { name: 'Accept quote' });
    expect(mocks.updateDataRequestResponse).toHaveBeenCalledWith('resp-uuid-1234', { status: 'under_review' });
    expect(mocks.toast).toHaveBeenCalledWith('Quote marked under review.', 'success');

    fireEvent.click(screen.getByRole('button', { name: 'Accept quote' }));
    const dialog = screen.getByRole('group', { name: 'Accept this quote?' });
    expect(within(dialog).getByText(/This is final\. Your request will be marked as matched and will stop taking new quotes\. All other open quotes on it will be rejected\. Accepting does not charge you and does not deliver any data\./)).toBeTruthy();
    expect(mocks.updateDataRequestResponse).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: 'Accept this quote?' })).toBeNull();
    expect(mocks.updateDataRequestResponse).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Accept quote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, accept quote' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Quote accepted.', 'success'));
    expect(mocks.updateDataRequestResponse).toHaveBeenLastCalledWith('resp-uuid-1234', { status: 'accepted' });
    expect(screen.queryByRole('button', { name: 'Accept quote' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject quote' })).toBeNull();
    expect(screen.getAllByText('Accepted').length).toBeGreaterThan(0);
  });

  it('shows the other open quotes as rejected after an accept', async () => {
    const req = makeRequest({ response_count: 2 });
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([
      makeResponse({ status: 'under_review' }),
      makeResponse({ id: 'resp-uuid-5678', proposal: 'A second supplier offers weekly regional extracts.' }),
    ]);
    mocks.updateDataRequestResponse.mockResolvedValueOnce(makeResponse({ status: 'accepted' }));

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept quote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, accept quote' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Mark under review' })).toBeNull());
    expect(screen.getByText('Rejected')).toBeTruthy();
    expect(screen.getByText('Accepted')).toBeTruthy();
  });

  it('asks before rejecting a quote', async () => {
    const req = makeRequest();
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse({ status: 'under_review' })]);
    mocks.updateDataRequestResponse.mockResolvedValueOnce(makeResponse({ status: 'rejected' }));

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject quote' }));
    expect(screen.getByText('This is final. You cannot accept this quote later.')).toBeTruthy();
    expect(mocks.updateDataRequestResponse).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, reject quote' }));

    await waitFor(() => expect(mocks.updateDataRequestResponse).toHaveBeenCalledWith('resp-uuid-1234', { status: 'rejected' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Reject quote' })).toBeNull());
  });

  it('sends one request when the confirm button is clicked twice', async () => {
    const req = makeRequest();
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse({ status: 'under_review' })]);
    let resolveUpdate: (value: DataRequestResponse) => void = () => {};
    mocks.updateDataRequestResponse.mockReturnValueOnce(new Promise<DataRequestResponse>((resolve) => { resolveUpdate = resolve; }));

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept quote' }));
    const confirm = screen.getByRole('button', { name: 'Yes, accept quote' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(mocks.updateDataRequestResponse).toHaveBeenCalledTimes(1);

    resolveUpdate(makeResponse({ status: 'accepted' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Quote accepted.', 'success'));
    expect(mocks.updateDataRequestResponse).toHaveBeenCalledTimes(1);
  });

  it('reloads and explains when another tab already changed the quote', async () => {
    const req = makeRequest();
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses
      .mockResolvedValueOnce([makeResponse({ status: 'under_review' })])
      .mockResolvedValue([makeResponse({ status: 'rejected' })]);
    mocks.updateDataRequestResponse.mockRejectedValueOnce(
      await axiosFailure(400, "Cannot transition response from 'rejected' to 'accepted'"),
    );

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept quote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, accept quote' }));

    expect(await screen.findByText('This quote changed since the page loaded. The latest status is shown.')).toBeTruthy();
    expect(screen.queryByText(/Cannot transition/)).toBeNull();
    await waitFor(() => expect(screen.getByText('Rejected')).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'Accept quote' })).toBeNull();
    expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(2);
  });

  it('says the change was not possible when the reload shows nothing changed', async () => {
    const req = makeRequest();
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse({ status: 'under_review' })]);
    mocks.updateDataRequestResponse.mockRejectedValueOnce(await axiosFailure(400, 'Not authorized to update this response'));

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reject quote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, reject quote' }));

    expect(await screen.findByText('That change was not possible. Try again or contact support.')).toBeTruthy();
    await waitFor(() => expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByText('That change was not possible. Try again or contact support.')).toBeTruthy();
    expect(screen.queryByText('This quote changed since the page loaded. The latest status is shown.')).toBeNull();
    expect(screen.queryByText(/Not authorized/)).toBeNull();
  });

  it.each<[DataRequestStatus, string]>([
    ['expired', 'To accept this quote, renew the request first.'],
    ['closed', 'Quotes on this request can no longer be accepted.'],
  ])('offers only reject on a quote under review when the request is %s', async (status, sentence) => {
    const req = makeRequest({ status });
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse({ status: 'under_review' })]);

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    expect(await screen.findByText(sentence)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject quote' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept quote' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Accept this quote?' })).toBeNull();
    if (status === 'expired') expect(screen.getByRole('button', { name: 'Renew request' })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 20));
    expect(mocks.updateDataRequestResponse).not.toHaveBeenCalled();
  });

  it('closes the accept confirmation when the request expires while it is open', async () => {
    const req = makeRequest({ response_count: 2 });
    const quotes = [
      makeResponse({ status: 'under_review' }),
      makeResponse({ id: 'resp-uuid-5678', proposal: 'A second supplier offers weekly regional extracts.', status: 'under_review' }),
    ];
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue(quotes);
    mocks.updateDataRequestResponse.mockRejectedValueOnce(
      await axiosFailure(400, 'Cannot accept response: data request cannot transition to matched'),
    );

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Accept quote' })).toHaveLength(2));
    let resolveReload: (value: DataRequestDetail) => void = () => {};
    mocks.getDataRequest.mockReturnValue(new Promise<DataRequestDetail>((resolve) => { resolveReload = resolve; }));

    // The second accept fails and starts a reload.
    fireEvent.click(screen.getAllByRole('button', { name: 'Accept quote' })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, accept quote' }));
    expect(await screen.findByText('That change was not possible. Try again or contact support.')).toBeTruthy();

    // The buyer opens the first accept while the reload is still pending.
    fireEvent.click(screen.getAllByRole('button', { name: 'Accept quote' })[0]);
    expect(screen.getByRole('group', { name: 'Accept this quote?' })).toBeTruthy();

    resolveReload(makeRequest({ response_count: 2, status: 'expired' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Accept this quote?' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Accept quote' })).toBeNull();
    expect(screen.getAllByText('To accept this quote, renew the request first.')).toHaveLength(2);
    expect(await screen.findByText('This quote changed since the page loaded. The latest status is shown.')).toBeTruthy();
    expect(mocks.updateDataRequestResponse).toHaveBeenCalledTimes(1);
  });

  it('reloads and says the result is unknown after a network error', async () => {
    const req = makeRequest();
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses
      .mockResolvedValueOnce([makeResponse({ status: 'under_review' })])
      .mockResolvedValue([makeResponse({ status: 'accepted' })]);
    mocks.updateDataRequestResponse.mockRejectedValueOnce(await axiosFailure(undefined));

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept quote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, accept quote' }));

    expect(await screen.findByText('We could not confirm the change. The latest status is shown.')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Accepted')).toBeTruthy());
    expect(mocks.toast).not.toHaveBeenCalledWith('Quote accepted.', 'success');
  });

  it('lets the seller edit and then withdraw a submitted quote after confirming', async () => {
    const req = makeRequest({ status: 'open' });
    const updated = makeResponse({
      proposal: 'Updated 24-month POS CSV delivery with schema docs.',
      proposed_price: 2200,
      proposed_timeline: '5 days',
      timeline: '5 days',
    });
    signIn(seller, 'seller-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse()]);
    useSellerThread();
    mocks.updateDataRequestResponse
      .mockResolvedValueOnce(updated)
      .mockResolvedValueOnce({ ...updated, status: 'withdrawn' });

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Edit quote' }));
    const receipt = screen.getByRole('status');
    fireEvent.change(within(receipt).getByLabelText('Proposal'), {
      target: { value: 'Updated 24-month POS CSV delivery with schema docs.' },
    });
    fireEvent.change(within(receipt).getByLabelText('Proposed Price (USD)'), { target: { value: '2200' } });
    fireEvent.change(within(receipt).getByLabelText('Timeline'), { target: { value: '5 days' } });
    fireEvent.click(within(receipt).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(screen.getByText('Updated 24-month POS CSV delivery with schema docs.')).toBeTruthy());
    expect(mocks.updateDataRequestResponse).toHaveBeenCalledWith('resp-uuid-1234', {
      proposal: 'Updated 24-month POS CSV delivery with schema docs.',
      proposed_price: 2200,
      proposed_timeline: '5 days',
    });
    expect(mocks.toast).toHaveBeenCalledWith('Quote updated.', 'success');

    fireEvent.click(screen.getByRole('button', { name: 'Withdraw quote' }));
    expect(screen.getByText('This is final. The buyer can no longer accept it, and you cannot edit it again.')).toBeTruthy();
    expect(mocks.updateDataRequestResponse).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, withdraw quote' }));

    await waitFor(() => expect(screen.getByText('You withdrew this quote.')).toBeTruthy());
    expect(mocks.updateDataRequestResponse).toHaveBeenLastCalledWith('resp-uuid-1234', { status: 'withdrawn' });
    expect(screen.queryByRole('button', { name: 'Withdraw quote' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit quote' })).toBeNull();
    expect(screen.queryByText('Your nonbinding quote is saved. No further submission is needed.')).toBeNull();
  });

  it('sends only the changed fields and skips the request when nothing changed', async () => {
    const req = makeRequest({ status: 'open' });
    signIn(seller, 'seller-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse()]);
    useSellerThread();
    mocks.updateDataRequestResponse.mockResolvedValueOnce(makeResponse({ proposed_price: 1800 }));

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit quote' }));
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Save changes' }));
    expect(mocks.updateDataRequestResponse).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Edit quote' }));
    fireEvent.change(within(screen.getByRole('status')).getByLabelText('Proposed Price (USD)'), { target: { value: '1800' } });
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mocks.updateDataRequestResponse).toHaveBeenCalledWith('resp-uuid-1234', { proposed_price: 1800 }));
  });

  it('hides seller changes while the buyer reviews the quote', async () => {
    const req = makeRequest();
    signIn(seller, 'seller-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse({ status: 'under_review' })]);
    useSellerThread();

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    expect(await screen.findByText('The buyer is reviewing this quote. It can no longer be edited or withdrawn.')).toBeTruthy();
    expect(screen.getByText(/Status: Under review/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit quote' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Withdraw quote' })).toBeNull();
  });

  it('replaces seller controls with a true sentence when the service requires Stripe payouts', async () => {
    const req = makeRequest({ status: 'open' });
    signIn(seller, 'seller-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse()]);
    useSellerThread();
    mocks.updateDataRequestResponse.mockRejectedValueOnce(await axiosFailure(403, {
      error: 'capability_required',
      capability: 'seller',
      persisted_status: 'provisioning',
      effective_status: 'provisioning',
      missing_steps: ['stripe_payouts_live'],
      reason: 'readiness_gap',
    }));

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Withdraw quote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, withdraw quote' }));

    expect(await screen.findByText(/Quote not changed\. To edit or withdraw a quote, first finish Stripe payouts setup in your dashboard\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open dashboard' }).getAttribute('href')).toBe('/dashboard');
    expect(screen.queryByRole('button', { name: 'Withdraw quote' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit quote' })).toBeNull();
    expect(screen.getByText(/Status: Submitted/)).toBeTruthy();
  });

  it('checks edited values locally before calling the service', async () => {
    const req = makeRequest({ status: 'open' });
    signIn(seller, 'seller-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse()]);
    useSellerThread();

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit quote' }));

    fireEvent.change(within(screen.getByRole('status')).getByLabelText('Proposed Price (USD)'), { target: { value: '-5' } });
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Enter a USD amount from 0 to 9,999,999,999.99 with up to two decimal places, or leave the price blank.', { selector: '[role="alert"]' })).toBeTruthy();

    fireEvent.change(within(screen.getByRole('status')).getByLabelText('Proposed Price (USD)'), { target: { value: '' } });
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('A saved price or timeline cannot be removed. Enter a value.')).toBeTruthy();

    fireEvent.change(within(screen.getByRole('status')).getByLabelText('Proposed Price (USD)'), { target: { value: '1500' } });
    fireEvent.change(within(screen.getByRole('status')).getByLabelText('Proposal'), { target: { value: 'Too short' } });
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(PROPOSAL_GUIDANCE, { selector: '[role="alert"]' })).toBeTruthy();
    expect(mocks.updateDataRequestResponse).not.toHaveBeenCalled();
  });

  it('keeps typed edits and shows plain text when the service refuses the fields', async () => {
    const req = makeRequest({ status: 'open' });
    signIn(seller, 'seller-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse()]);
    useSellerThread();
    mocks.updateDataRequestResponse
      .mockRejectedValueOnce(await axiosFailure(422, [{ msg: 'String should have at least 20 characters', loc: ['body', 'proposal'] }]))
      .mockRejectedValueOnce(await axiosFailure(400, { code: 'proposal_refused', message: 'Remove contact details from the proposal.' }));

    render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit quote' }));
    const typed = 'Twenty four months of cleaned POS files.';
    fireEvent.change(within(screen.getByRole('status')).getByLabelText('Proposal'), { target: { value: typed } });
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Quote not changed. Review the quote fields and try again.')).toBeTruthy();
    expect(screen.queryByText(/String should have/)).toBeNull();
    expect((within(screen.getByRole('status')).getByLabelText('Proposal') as HTMLTextAreaElement).value).toBe(typed);

    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Quote not changed. Remove contact details from the proposal.')).toBeTruthy();
    expect((within(screen.getByRole('status')).getByLabelText('Proposal') as HTMLTextAreaElement).value).toBe(typed);
    expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(1);
  });

  it('drops a quote status result that lands after an account switch (MEDIUM-491-1)', async () => {
    const req = makeRequest();
    signIn(buyer, 'buyer-token');
    mocks.getDataRequest.mockResolvedValue(req);
    mocks.getDataRequestResponses.mockResolvedValue([makeResponse({ status: 'under_review' })]);
    let resolveUpdate: (value: DataRequestResponse) => void = () => {};
    mocks.updateDataRequestResponse.mockReturnValueOnce(new Promise<DataRequestResponse>((resolve) => { resolveUpdate = resolve; }));

    const view = render(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Accept quote' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, accept quote' }));
    await waitFor(() => expect(mocks.updateDataRequestResponse).toHaveBeenCalledTimes(1));

    // Log out / switch account while the PATCH is in flight.
    mocks.auth.user = { ...buyer, id: 'buyer-2', email: 'other@example.com' };
    mocks.auth.token = 'other-token';
    view.rerender(<DataRequestDetailClient initialRequest={req} slug="sample-data-request" />);
    resolveUpdate(makeResponse({ status: 'accepted' }));
    await new Promise((r) => setTimeout(r, 20));

    expect(mocks.toast).not.toHaveBeenCalledWith('Quote accepted.', 'success');
    expect(screen.queryByRole('group', { name: 'Accept this quote?' })).toBeNull();
  });
});
