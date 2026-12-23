// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import type React from 'react';
import http from 'node:http';
import https from 'node:https';
import fixture from '@/tests/fixtures/buyer-request-anonymization-chunk1.json';
import { resumeAuthContinuation } from '@/lib/aim-data-continuation';
import { advanceAuthSessionOwner, authSessionOwner } from '@/lib/auth-session-owner';
import type { CapabilityReadiness } from '@/api/capabilities';
import { openCheckpoint } from '@/lib/continuity/checkpoint';
import { openRespondCheckpoint, RespondContinuity, type RespondAdmission } from '@/lib/continuity/respond';
import type { DataRequestDetail, DataRequestResponse, RequestPublicationPreparation, User } from '@/types';
import { AxiosError, AxiosHeaders } from 'axios';
import DataRequestDetailClient from './DataRequestDetailClient';

const mocks = vi.hoisted(() => ({
  auth: {
    user: null as User | null,
    isAuthenticated: false,
    hydrated: true,
    token: null as string | null,
  },
  routerPush: vi.fn(),
  getCapabilities: vi.fn(),
  toast: vi.fn(),
  getDataRequest: vi.fn(),
  getRequestThreadSelector: vi.fn(),
  updateDataRequest: vi.fn(),
  publishDataRequest: vi.fn(),
  deleteDataRequest: vi.fn(),
  renewDataRequest: vi.fn(),
  submitDataRequestResponse: vi.fn(),
  getDataRequestResponses: vi.fn(),
  confirmDataRequestPublication: vi.fn(),
  withdrawDataRequestPublication: vi.fn(),
}));

vi.mock('@/store/auth', () => ({
  useAuthStore: Object.assign((select?: (auth: typeof mocks.auth) => unknown) => select ? select(mocks.auth) : mocks.auth, { getState: () => mocks.auth }),
}));

vi.mock('@/api/capabilities', () => ({ getCapabilities: mocks.getCapabilities }));

const activeCapability: CapabilityReadiness = { persisted_status: 'active', effective_status: 'active', missing_steps: [], reason: null };
function capabilities(seller = activeCapability) {
  return { buyer: activeCapability, seller, next_action: null };
}

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.routerPush }),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

vi.mock('next/link', () => ({
  default: ({
    children,
    href,
    className,
  }: {
    children: React.ReactNode;
    href: string;
    className?: string;
  }) => (
    <a href={href} className={className} data-next-link>
      {children}
    </a>
  ),
}));

vi.mock('@/components/Toast', () => ({
  useToast: () => ({ toast: mocks.toast }),
}));

vi.mock('@/api/data-requests', async () => ({
  ...await vi.importActual<typeof import('@/api/data-requests')>('@/api/data-requests'),
  getDataRequest: mocks.getDataRequest,
  getRequestThreadSelector: mocks.getRequestThreadSelector,
  updateDataRequest: mocks.updateDataRequest,
  publishDataRequest: mocks.publishDataRequest,
  deleteDataRequest: mocks.deleteDataRequest,
  renewDataRequest: mocks.renewDataRequest,
  submitDataRequestResponse: mocks.submitDataRequestResponse,
  getDataRequestResponses: mocks.getDataRequestResponses,
  confirmDataRequestPublication: mocks.confirmDataRequestPublication,
  withdrawDataRequestPublication: mocks.withdrawDataRequestPublication,
}));

const owner: User = {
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

type ExistingRequest = DataRequestDetail & { slug: string };

function makeDraft(): ExistingRequest {
  return {
    id: 'request-1',
    slug: 'draft-request',
    title: 'Private Draft Request',
    description: 'A request that is visible only to its owner.',
    categories: ['healthcare'],
    urgency: 'normal',
    price_range_min: null,
    price_range_max: null,
    currency: 'USD',
    status: 'draft',
    response_count: 0,
    buyer_display_name: 'Buyer',
    created_at: '2026-07-31T00:00:00Z',
    updated_at: null,
    format_preferences: ['csv'],
    provenance_requirements: null,
    published_at: null,
    buyer_id: owner.id,
  };
}

const connectorDraftId = '00000000-0000-4000-8000-000000000001';
function makeGatedDraft(publication_preparation: RequestPublicationPreparation) {
  return { ...makeDraft(), id: connectorDraftId, slug: null, publication_preparation };
}

function makePreview(revision: string, fields: { label: string; value: string }[]) {
  return {
    status: 'preview_ready' as const,
    binding: { revision, render_digest: (revision === 'rev-1' ? 'a' : 'b').repeat(64), screening_policy_version: 'screen-1' },
    public_content_hash: 'same-normalized-hash',
    policy_version: 'consent-1',
    presentation: { language: 'en', slug: 'synthetic-data', fields },
  };
}

function makeOwnerRequest(overrides: Partial<ExistingRequest> = {}): ExistingRequest {
  return {
    ...makeDraft(),
    slug: 'buyer-request',
    title: 'Buyer Request',
    status: 'open',
    public_consent_status: 'required',
    public_content_hash: 'a'.repeat(64),
    required_public_consent_policy_version: 'request-publication-v1',
    publication_decision: 'action_required',
    publication_reason: 'public_consent_required',
    publication_decision_version: 1,
    publication_next_action: 'Confirm the current public text for publication.',
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('DataRequestDetailClient authenticated fallback loading', () => {
  beforeEach(() => {
    const refuseNetwork = () => { throw new Error('Unmocked network refused'); };
    vi.stubGlobal('fetch', vi.fn(refuseNetwork));
    vi.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(refuseNetwork);
    vi.spyOn(http, 'request').mockImplementation(refuseNetwork);
    vi.spyOn(https, 'request').mockImplementation(refuseNetwork);
    mocks.auth.user = owner;
    mocks.auth.isAuthenticated = true;
    mocks.getDataRequestResponses.mockResolvedValue([]);
    mocks.getRequestThreadSelector.mockResolvedValue({ contract: 'request-thread-v1', request_id: 'request-1', side: 'buyer', availability: 'off', threads: [] });
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    vi.resetAllMocks();
    mocks.auth.token = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    [undefined, null],
    [0, '0 responses'],
    [1, '1 response'],
    [2, '2 responses'],
  ])('displays the public detail response indicator for a count of %s', (response_count, expected) => {
    mocks.auth.user = null;
    mocks.auth.isAuthenticated = false;
    const request = makeOwnerRequest({ status: 'responses_received', response_count });

    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    expect(screen.queryByText(/^\d*\s*responses?$/)?.textContent ?? null).toBe(expected);
    if (expected) {
      expect(within(screen.getByText(expected).parentElement!).getByText('Open for responses')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Log in to Respond' })).toBeTruthy();
    }
    expect(screen.queryAllByText('responses received')).toHaveLength(response_count === undefined ? 1 : 0);
    expect(Boolean(screen.queryByText('Responses are visible to the requester and to the sellers who sent them.')))
      .toBe(Boolean(response_count));
  });

  it.each([
    ['open', null, 'Open for responses'],
    ['closed', null, 'Closed to responses'],
    ['responses_received', 'Sample requests cannot receive public responses.', 'Responses unavailable'],
  ] as const)('shows %s with refusal %s beside the public count', (status, response_refusal, label) => {
    mocks.auth.user = null;
    mocks.auth.isAuthenticated = false;
    const request = makeOwnerRequest({ status, response_refusal, response_count: 1, is_sample: true });
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    expect(within(screen.getByText('1 response').parentElement!).getByText(label)).toBeTruthy();
    if (response_refusal) expect(screen.getByRole('button', { name: 'Log in to Respond' })).toHaveProperty('disabled', true);
    if (status === 'closed') expect(screen.queryByRole('link', { name: 'Log in to Respond' })).toBeNull();
  });

  it.each([
    [undefined, '/requests'],
    ['page=3&category=retail&search=sales+%26+inventory', '/requests?page=3&category=retail&search=sales+%26+inventory'],
  ])('links directly back to the requests board with query %s', (boardQuery, destination) => {
    const request = makeOwnerRequest();
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} boardQuery={boardQuery} />);

    const link = screen.getByRole('link', { name: /Back to requests/ });
    expect(link.getAttribute('href')).toBe(destination);
    expect(link.hasAttribute('data-next-link')).toBe(false);
  });

  it('shows the full generated title on the public detail page', () => {
    mocks.auth.user = null;
    mocks.auth.isAuthenticated = false;
    const title = 'I need an entirely synthetic retail sales dataset to test a sales analytics dashboard';
    const request = makeOwnerRequest({
      title: 'I need an entirely synthetic retail sales dataset to test a sales analytics...',
      description: `${title}. Include transactions from multiple regions.`,
      urgency: 'urgent',
    });

    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    const heading = screen.getByRole('heading', { level: 1, name: title });
    expect(heading.classList.contains('whitespace-normal')).toBe(true);
    expect(heading.className).not.toMatch(/truncate|line-clamp/);
    expect(screen.getByText('Urgent')).toBeTruthy();
    expect(screen.queryByText('urgent urgency')).toBeNull();
  });

  it.each([
    { ownerDraftFields: false, approvalState: null },
    { ownerDraftFields: true, approvalState: { status: 'approved' } },
  ])('follows the shared publication journey (owner draft fields: $ownerDraftFields)', async ({ ownerDraftFields, approvalState }) => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', 'true');
    const base = { ...makeDraft(), id: connectorDraftId };
    const ownerResponse = ({ slug, status, publication_preparation, ...fields }: typeof fixture.draft) => ({
      ...base,
      ...fields,
      slug,
      status,
      publication_preparation,
      ...(ownerDraftFields ? {
        title: '', description: '', categories: [], format_preferences: [], regulatory_requirements: [],
        provenance_requirements: null, draft_fields: fields,
      } : {}),
    });
    const preview = fixture.preview.publication_preparation;
    mocks.getDataRequest.mockResolvedValueOnce(ownerResponse(fixture.draft));
    mocks.updateDataRequest
      .mockResolvedValueOnce(ownerResponse(fixture.edited))
      .mockResolvedValueOnce(ownerResponse(fixture.corrected));
    mocks.publishDataRequest
      .mockResolvedValueOnce(ownerResponse(fixture.correction_required))
      .mockResolvedValueOnce(ownerResponse(fixture.preview));
    mocks.confirmDataRequestPublication.mockResolvedValueOnce({
      ...base, ...fixture.approved, publication_preparation: approvalState,
    });
    const draftView = render(<DataRequestDetailClient slug={base.id} initialRequest={null} />);

    const editRequest = async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Edit request' }));
      return within(screen.getByRole('form', { name: 'Edit request' }));
    };
    const edit = await editRequest();
    expect(edit.getByDisplayValue(fixture.create.title)).toBeTruthy();
    expect(edit.getByDisplayValue(fixture.create.description)).toBeTruthy();
    expect(edit.getByDisplayValue(fixture.create.categories.join(', '))).toBeTruthy();
    fireEvent.change(edit.getByLabelText('Categories'), { target: { value: fixture.edit.categories.join(', ') } });
    fireEvent.click(edit.getByRole('button', { name: 'Save changes' }));
    const editedFields = {
      title: fixture.create.title,
      description: fixture.create.description,
      categories: fixture.edit.categories,
      format_preferences: fixture.create.format_preferences,
      regulatory_requirements: fixture.create.regulatory_requirements,
      provenance_requirements: fixture.create.provenance_requirements,
    };
    expect(mocks.updateDataRequest).toHaveBeenNthCalledWith(1, base.id, editedFields);

    const prepare = async () => fireEvent.click(await screen.findByRole('button', { name: 'Prepare preview' }));
    await prepare();
    expect(await screen.findByText(/This version is private. Edit the request/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve this version' })).toBeNull();

    const correction = await editRequest();
    expect(correction.getByDisplayValue(fixture.edited.categories.join(', '))).toBeTruthy();
    fireEvent.change(correction.getByLabelText('Description'), { target: { value: fixture.correct.description } });
    fireEvent.click(correction.getByRole('button', { name: 'Save changes' }));
    expect(mocks.updateDataRequest).toHaveBeenNthCalledWith(2, base.id, {
      ...editedFields,
      description: fixture.correct.description,
    });
    await prepare();

    const approval = await screen.findByRole('button', { name: 'Approve this version' });
    const presentation = screen.getByRole('region', { name: 'Prepare for publication' });
    expect(presentation.querySelector('[lang]')?.getAttribute('lang')).toBe(preview.presentation.language);
    expect(Array.from(presentation.querySelectorAll('dt, dd'), node => node.textContent)).toEqual([
      ...preview.presentation.fields.flatMap(({ label, value }) => [label, value]),
      'Public address after approval', `https://ai.market/requests/${preview.presentation.slug}`,
    ]);
    const servingHref = `/requests/${fixture.serving.slug}`;
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Refresh' })).toBeNull();
    expect(fixture.preview.slug).toBeNull();
    expect(mocks.publishDataRequest.mock.calls).toEqual([[base.id], [base.id]]);

    fireEvent.click(approval);
    expect(mocks.confirmDataRequestPublication).toHaveBeenCalledExactlyOnceWith(
      base.id, fixture.confirmation.public_content_hash, fixture.confirmation.policy_version, preview.binding,
    );
    expect((await screen.findByRole('link', { name: 'Refresh' })).getAttribute('href')).toBe(servingHref);
    expect(screen.queryByRole('region', { name: 'Prepare for publication' })).toBeNull();
    draftView.unmount();

    mocks.auth.user = null;
    mocks.auth.isAuthenticated = false;
    mocks.getDataRequest.mockResolvedValueOnce({ ...base, ...fixture.serving, buyer_display_name: null });
    render(<DataRequestDetailClient slug={fixture.serving.slug} initialRequest={null} />);
    expect(await screen.findByRole('heading', { name: fixture.serving.title })).toBeTruthy();
    expect(screen.getByText(fixture.serving.description)).toBeTruthy();
    expect(screen.queryByText(fixture.correct.description)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit request' })).toBeNull();
    expect(mocks.getDataRequest.mock.calls).toEqual([[base.id], [fixture.serving.slug]]);
  });

  it('keeps the approved public version on its slug until the owner approves the replacement', async () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', 'true');
    const published: DataRequestDetail = {
      ...makeDraft(), ...fixture.approved, id: connectorDraftId, published_at: '2026-07-31T00:00:00Z',
      status: 'open', urgency: 'high', publication_decision: 'eligible', public_consent_status: 'consented',
    };
    const slug = fixture.serving.slug;
    const revisedTitle = 'Regional weather observations for research';
    const privateDescription = fixture.correct.description + ' We need an estimate at scale. App events should cover usage. synthetic-private-marker@example.invalid';
    const replacement: DataRequestDetail = { ...published, title: revisedTitle };
    const unprepared = { status: 'unprepared' } as const;
    const preview = {
      ...fixture.preview.publication_preparation,
      status: 'preview_ready',
      binding: {
        ...fixture.preview.publication_preparation.binding,
        revision: '00000000-0000-4000-8000-000000000002',
        render_digest: 'a'.repeat(64),
      },
      public_content_hash: 'b'.repeat(64),
      presentation: {
        ...fixture.preview.publication_preparation.presentation,
        fields: fixture.preview.publication_preparation.presentation.fields.map(field =>
          field.label === 'Title' ? { ...field, value: revisedTitle } : field),
      },
    } satisfies RequestPublicationPreparation;
    let ownerResponse = published;
    let serving = { ...makeDraft(), ...fixture.serving, buyer_display_name: null };
    mocks.getDataRequest.mockImplementation(async () => mocks.auth.isAuthenticated ? ownerResponse : serving);
    mocks.updateDataRequest
      .mockImplementationOnce(async () => ownerResponse = {
        ...published, description: privateDescription, publication_preparation: unprepared,
      })
      .mockImplementationOnce(async () => ownerResponse = {
        ...published, title: revisedTitle, description: fixture.correct.description, publication_preparation: unprepared,
      });
    mocks.publishDataRequest
      .mockImplementationOnce(async () => ownerResponse = {
        ...ownerResponse, publication_preparation: { status: 'correction_required' },
      })
      .mockImplementationOnce(async () => ownerResponse = { ...ownerResponse, publication_preparation: preview });
    mocks.confirmDataRequestPublication.mockImplementation(async () => {
      serving = { ...serving, title: revisedTitle };
      return ownerResponse = replacement;
    });

    const openRequest = () => render(<DataRequestDetailClient slug={slug} initialRequest={null} />);
    const expectPublicVersion = async (title: string) => {
      mocks.auth.user = null;
      mocks.auth.isAuthenticated = false;
      const view = openRequest();
      expect(await screen.findByRole('heading', { name: title })).toBeTruthy();
      expect(screen.getByText(fixture.serving.description)).toBeTruthy();
      expect(screen.queryByText(/synthetic-private-marker/)).toBeNull();
      expect(screen.queryByText(fixture.correct.description)).toBeNull();
      expect(screen.queryByRole('region', { name: 'Prepare for publication' })).toBeNull();
      view.unmount();
      mocks.auth.user = owner;
      mocks.auth.isAuthenticated = true;
    };
    const editRequest = async (title: string, description: string) => {
      fireEvent.click(await screen.findByRole('button', { name: 'Edit request' }));
      fireEvent.change(screen.getByLabelText('Title'), { target: { value: title } });
      fireEvent.change(screen.getByLabelText('Description'), { target: { value: description } });
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    };
    const prepare = async () => fireEvent.click(await screen.findByRole('button', { name: 'Prepare preview' }));

    let view = openRequest();
    expect(await screen.findByRole('heading', { name: fixture.serving.title })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Prepare preview' })).toBeNull();
    await editRequest(fixture.serving.title, privateDescription);
    expect(await screen.findByRole('button', { name: 'Prepare preview' })).toBeTruthy();
    expect(mocks.updateDataRequest).toHaveBeenNthCalledWith(1, published.id, expect.objectContaining({
      description: privateDescription,
    }));
    view.unmount();
    await expectPublicVersion(fixture.serving.title);

    view = openRequest();
    await prepare();
    expect(await screen.findByText(/This version is private/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve this version' })).toBeNull();
    await editRequest(revisedTitle, fixture.correct.description);
    await prepare();
    expect(mocks.updateDataRequest).toHaveBeenNthCalledWith(2, published.id, expect.objectContaining({
      title: revisedTitle, description: fixture.correct.description,
    }));
    const region = within(await screen.findByRole('region', { name: 'Prepare for publication' }));
    expect(await region.findByRole('button', { name: 'Approve this version' })).toBeTruthy();
    expect(region.getByText('The current version stays public while these changes are pending.')).toBeTruthy();
    expect(region.getByText(revisedTitle)).toBeTruthy();
    expect(region.getByText(fixture.serving.description)).toBeTruthy();
    expect(region.getByText(`https://ai.market/requests/${slug}`)).toBeTruthy();
    expect(mocks.publishDataRequest.mock.calls).toEqual([[published.id], [published.id]]);
    expect(mocks.confirmDataRequestPublication).not.toHaveBeenCalled();
    view.unmount();
    await expectPublicVersion(fixture.serving.title);

    view = openRequest();
    fireEvent.click(await screen.findByRole('button', { name: 'Approve this version' }));
    expect(mocks.confirmDataRequestPublication).toHaveBeenCalledExactlyOnceWith(
      published.id, preview.public_content_hash, preview.policy_version, preview.binding,
    );
    expect((await screen.findByRole('link', { name: 'Refresh' })).getAttribute('href')).toBe(`/requests/${slug}`);
    expect(screen.queryByRole('region', { name: 'Prepare for publication' })).toBeNull();
    view.unmount();
    await expectPublicVersion(revisedTitle);
  });

  it('prepares a private connector draft by ID once and displays only its screened presentation for approval', async () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', 'true');
    const draft = makeGatedDraft({ status: 'unprepared' });
    const pending = deferred<DataRequestDetail>();
    const preview = makePreview('rev-1', [
      { label: 'Title', value: 'Synthetic weather dataset' },
      { label: 'Deliverable', value: '240 hours of SYNTHETIC-DATA' },
    ]);
    mocks.getDataRequest.mockResolvedValue(draft);
    mocks.publishDataRequest.mockReturnValue(pending.promise);
    render(<DataRequestDetailClient slug={draft.id} initialRequest={null} />);
    const prepare = await screen.findByRole('button', { name: 'Prepare preview' });
    act(() => { fireEvent.click(prepare); fireEvent.click(prepare); });
    expect(mocks.publishDataRequest).toHaveBeenCalledExactlyOnceWith(draft.id);
    expect(screen.queryByRole('button', { name: 'Approve this version' })).toBeNull();
    await act(async () => pending.resolve({ ...draft, publication_preparation: { status: 'preparing' } }));
    expect(screen.getByText(/being checked/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /synthetic-data/ })).toBeNull();
    mocks.getDataRequest.mockResolvedValue({ ...draft, publication_preparation: preview });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    const presentation = await screen.findByRole('region', { name: 'Prepare for publication' });
    const view = within(presentation);
    expect(view.getByText('240 hours of SYNTHETIC-DATA')).toBeTruthy();
    expect(view.queryByText(draft.description)).toBeNull();
    expect(view.getByText('https://ai.market/requests/synthetic-data').tagName).toBe('DD');
    mocks.confirmDataRequestPublication.mockResolvedValue({
      ...draft, publication_preparation: null, slug: 'synthetic-data', status: 'open', publication_decision: 'eligible',
    });
    fireEvent.click(view.getByRole('button', { name: 'Approve this version' }));
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith('Your request is now available to the market.', 'success'));
    expect(mocks.confirmDataRequestPublication).toHaveBeenCalledExactlyOnceWith(
      draft.id, preview.public_content_hash, preview.policy_version, preview.binding,
    );
    expect(screen.getByRole('link', { name: 'Refresh' }).getAttribute('href')).toBe('/requests/synthetic-data');
  });

  it('clears a rejected preview and requires explicit approval of the reordered revision even with the same consent hash', async () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', 'true');
    const fields = [{ label: 'Dataset', value: 'SYNTHETIC-DATA' }, { label: 'Duration', value: '240 hours' }];
    const original = makePreview('rev-1', fields);
    const draft = makeGatedDraft(original);
    const reordered = makePreview('rev-2', [...fields].reverse());
    mocks.getDataRequest.mockResolvedValue(draft);
    mocks.confirmDataRequestPublication.mockRejectedValueOnce(responseFailure(409, 'synthetic private provider detail'));
    render(<DataRequestDetailClient slug={draft.id} initialRequest={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Approve this version' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/no longer current/);
    expect(screen.queryByText('synthetic private provider detail')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve this version' })).toBeNull();
    expect(mocks.confirmDataRequestPublication).toHaveBeenCalledTimes(1);
    mocks.getDataRequest.mockResolvedValue({ ...draft, publication_preparation: reordered });
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    const approve = await screen.findByRole('button', { name: 'Approve this version' });
    const view = await screen.findByRole('region', { name: 'Prepare for publication' });
    expect(Array.from(view.querySelectorAll('dt')).slice(0, 2).map(term => term.textContent)).toEqual(['Duration', 'Dataset']);
    expect(mocks.confirmDataRequestPublication).toHaveBeenCalledTimes(1);
    mocks.confirmDataRequestPublication.mockResolvedValue(draft);
    fireEvent.click(approve);
    expect(mocks.confirmDataRequestPublication).toHaveBeenNthCalledWith(
      2, draft.id, original.public_content_hash, reordered.policy_version, reordered.binding,
    );
  });

  it.each(['added dataset', 'missing required dataset', 'incompatible units'])('prompts a private correction when screening reports %s', async () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', 'true');
    const draft = makeGatedDraft({ status: 'correction_required' });
    mocks.getDataRequest.mockResolvedValue(draft);
    render(<DataRequestDetailClient slug={draft.id} initialRequest={null} />);
    expect(await screen.findByText(/This version is private/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve this version' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Edit request' }));
    expect(screen.getByRole('form', { name: 'Edit request' })).toBeTruthy();
    expect(mocks.publishDataRequest).not.toHaveBeenCalled();
  });

  it('saves an owner correction privately and waits for a fresh prepare action', async () => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', 'true');
    const draft = makeGatedDraft({ status: 'correction_required' });
    mocks.getDataRequest.mockResolvedValue(draft);
    mocks.updateDataRequest.mockResolvedValue(makeGatedDraft({ status: 'unprepared' }));
    render(<DataRequestDetailClient slug={draft.id} initialRequest={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit request' }));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: '240 hours of synthetic weather observations' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const prepare = await screen.findByRole('button', { name: 'Prepare preview' });
    expect(mocks.updateDataRequest).toHaveBeenCalledExactlyOnceWith(draft.id, expect.objectContaining({
      description: '240 hours of synthetic weather observations',
    }));
    expect(mocks.publishDataRequest).not.toHaveBeenCalled();
    expect(mocks.confirmDataRequestPublication).not.toHaveBeenCalled();
    mocks.publishDataRequest.mockResolvedValue(makeGatedDraft({ status: 'preparing' }));
    fireEvent.click(prepare);
    expect(mocks.publishDataRequest).toHaveBeenCalledExactlyOnceWith(draft.id);
    expect(await screen.findByText(/being checked/)).toBeTruthy();
  });

  it.each(['false', 'true'])('offers sign-in recovery for signed-out draft UUIDs when anonymization is %s', async (flag) => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', flag);
    mocks.auth.user = null;
    mocks.auth.isAuthenticated = false;
    mocks.getDataRequest.mockRejectedValue(responseFailure(404, 'Request not found'));
    window.history.replaceState(null, '', `/requests/${connectorDraftId}`);
    render(<DataRequestDetailClient slug={connectorDraftId} initialRequest={null} />);
    await screen.findByRole('heading', { name: 'Request not found' });
    const link = screen.queryByRole('link', { name: 'Sign in to continue' });
    expect(link?.getAttribute('href') ?? null).toBe(`/login?redirect=%2Frequests%2F${connectorDraftId}`);
    expect(screen.getByRole('link', { name: 'Browse Requests' }).getAttribute('href')).toBe('/requests');
    expect(mocks.getDataRequestResponses).not.toHaveBeenCalled();
  });

  it.each(['false', 'true'])('shows a signed-out visitor the same draft UUID page whether the private request exists, with anonymization %s (J3-06)', async (flag) => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', flag);
    mocks.auth.user = null;
    mocks.auth.isAuthenticated = false;
    const missingId = '00000000-0000-4000-8000-0000000000ff';
    const pages: string[] = [];
    for (const [id, read] of [
      [missingId, () => mocks.getDataRequest.mockRejectedValue(responseFailure(404, 'Data request not found'))],
      [connectorDraftId, () => mocks.getDataRequest.mockRejectedValue(responseFailure(404, 'Data request not found'))],
      [connectorDraftId, () => mocks.getDataRequest.mockRejectedValue(responseFailure(403, 'Not the owner of this request'))],
      [connectorDraftId, () => mocks.getDataRequest.mockResolvedValue(makeGatedDraft(makePreview('rev-1', [{ label: 'Dataset', value: 'Synthetic private preview' }])))],
    ] as const) {
      cleanup();
      read();
      window.history.replaceState(null, '', `/requests/${id}`);
      const view = render(<DataRequestDetailClient slug={id} initialRequest={null} />);
      await screen.findByRole('heading', { name: 'Request not found' });
      expect(screen.getByText('If this is your private request, please sign in to continue. Otherwise, it was removed or does not exist.')).toBeTruthy();
      expect(screen.queryByText(/Synthetic private preview|Not the owner|Data request not found/)).toBeNull();
      pages.push(view.container.innerHTML.replaceAll(id, '<id>'));
    }
    expect(new Set(pages).size).toBe(1);
    expect(mocks.getDataRequestResponses).not.toHaveBeenCalled();
  });

  it.each([
    ['false', 'a valid', '00000000-0000-4000-8000-000000000002', '?response_id=00000000-0000-4000-8000-000000000002'],
    ['true', 'a valid', '00000000-0000-4000-8000-000000000002', '?response_id=00000000-0000-4000-8000-000000000002'],
    ['true', 'an invalid', 'not-a-uuid', ''],
    ['true', 'a duplicate', '00000000-0000-4000-8000-000000000002&response_id=00000000-0000-4000-8000-000000000003', ''],
  ])('builds the sign-in return target with anonymization %s and %s response ID', async (flag, _label, responseQuery, expectedQuery) => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', flag);
    mocks.auth.user = null;
    mocks.auth.isAuthenticated = false;
    mocks.getDataRequest.mockRejectedValue(responseFailure(404, 'Request not found'));
    const requestPath = `/requests/${connectorDraftId}`;
    window.history.replaceState(null, '', `${requestPath}?response_id=${responseQuery}&search=50%25+discount`);
    render(<DataRequestDetailClient slug={connectorDraftId} initialRequest={null} />);

    const link = await screen.findByRole('link', { name: expectedQuery ? 'Sign in' : 'Sign in to continue' });
    const loginUrl = new URL(link.getAttribute('href')!, window.location.origin);
    const redirect = loginUrl.searchParams.get('redirect');
    expect(loginUrl.pathname).toBe('/login');
    expect(redirect).toBe(`${requestPath}${expectedQuery}`);
    expect(resumeAuthContinuation(redirect)).toBe(`${requestPath}${expectedQuery}`);
    expect(mocks.getDataRequestResponses).not.toHaveBeenCalled();
  });

  it.each(['held', 'nonowner'] as const)('suppresses owner preview and approval when %s', async (access) => {
    vi.stubEnv('NEXT_PUBLIC_BUYER_REQUEST_ANONYMIZATION_ENABLED', access === 'nonowner' ? 'true' : '');
    if (access === 'nonowner') mocks.auth.user = { ...owner, id: 'another-buyer' };
    const draft = makeGatedDraft(makePreview('rev-1', [{ label: 'Dataset', value: 'Synthetic private preview' }]));
    mocks.getDataRequest.mockResolvedValue(draft);
    render(<DataRequestDetailClient slug={draft.id} initialRequest={null} />);
    await screen.findByRole('heading', { name: access === 'nonowner' ? 'Request not found' : draft.title });
    expect(screen.queryByText('Synthetic private preview')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve this version' })).toBeNull();
    expect(mocks.publishDataRequest).not.toHaveBeenCalled();
  });

  it.each([true, false, undefined, 'true', 1, null])('tags only an explicit sample flag (%s) beside the detail title', async is_sample => {
    mocks.auth.user = null;
    mocks.auth.isAuthenticated = false;
    const extra = is_sample === undefined ? {} : { is_sample };
    const request = { ...makeOwnerRequest(), title: 'Synthetic data request', ...extra } as ExistingRequest;
    mocks.getDataRequest.mockResolvedValue(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    await waitFor(() => expect(mocks.getDataRequest).toHaveBeenCalled());
    const heading = screen.getByRole('heading', { name: 'Synthetic data request' });
    const header = within(heading.parentElement!);
    expect(header.queryByText('(SAMPLE)') !== null).toBe(is_sample === true);
    expect(screen.getByText('Open for responses')).toBeTruthy();
    expect(screen.queryAllByText('(SAMPLE)')).toHaveLength(is_sample === true ? 1 : 0);
    expect(screen.getByRole('link', { name: /Back to requests/ }).getAttribute('href')).toBe('/requests');
  });

  it.each([
    ['**Title: Licensed retail data**', '**Title: Licensed retail data**. Buyer description.', 'Licensed retail data'],
    ['**Title: Licensed retail transaction data for regional demand forecasting...', '**Title: Licensed retail transaction data for regional demand forecasting and inventory planning**. Buyer description.', 'Licensed retail transaction data for regional demand forecasting and inventory planning'],
    ['**Title: Explicit title**', '**Title: Different title**. Buyer description.', '**Title: Explicit title**'],
    ['Ordinary explicit title', '**Title: Different title**. Buyer description.', 'Ordinary explicit title'],
  ])('displays the guarded detail title without changing owner values: %s', async (title, description, display) => {
    const request = makeOwnerRequest({ title, description });
    mocks.getDataRequest.mockResolvedValue(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    expect(await screen.findByRole('heading', { name: display })).toBeTruthy();
    expect(screen.getByText(description)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit request' }));
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveProperty('value', title);
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveProperty('value', description);
    expect(request.title).toBe(title);
    expect(request.slug).toBe('buyer-request');
    expect(mocks.updateDataRequest).not.toHaveBeenCalled();
  });

  const savedQuote = {
    id: '00000000-0000-4000-8000-000000000001', request_id: 'request-1', proposal: 'Available dataset for review',
    proposed_price: 125, proposed_timeline: '2 weeks', status: 'submitted',
    created_at: '2026-10-06T00:00:00Z', updated_at: null,
  };
  function keyedQuote() {
    return { ...savedQuote, client_response_id: mocks.submitDataRequestResponse.mock.calls.at(-1)?.[1].client_response_id as string };
  }

  async function renderSupplier(overrides: Partial<ExistingRequest> = {}) {
    mocks.auth.user = { ...owner, id: 'supplier-1', role: 'seller' };
    const request = makeOwnerRequest(overrides);
    mocks.getDataRequest.mockResolvedValue(request);
    const view = render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    await waitFor(() => expect(mocks.getDataRequestResponses).toHaveBeenCalledWith(request.id));
    await act(async () => { await mocks.getDataRequestResponses.mock.results.at(-1)?.value; });
    return { ...view, request };
  }

  function fillQuote() {
    fireEvent.change(screen.getByRole('textbox', { name: 'Proposal' }), { target: { value: 'Available dataset for review' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Proposed Price (USD)' }), { target: { value: '125' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Timeline' }), { target: { value: '2 weeks' } });
  }

  const responseRefusal = 'Cannot respond: this is a sample request for demonstration; nobody will review proposals';

  it.each(['open', 'responses_received'] as const)('shows the refusal and blocks seller submissions for %s requests', async status => {
    await renderSupplier({ status, response_refusal: responseRefusal });
    expect(screen.getByRole('status').textContent).toBe(responseRefusal);
    const submit = screen.getByRole('button', { name: 'Submit Response' });
    expect(submit).toHaveProperty('disabled', true);
    fillQuote();
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.click(submit);
    fireEvent.submit(submit.closest('form')!);
    expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it.each([null, undefined, ''])('preserves seller submission when response_refusal is %s', async response_refusal => {
    mocks.submitDataRequestResponse.mockImplementation(async () => keyedQuote());
    await renderSupplier(response_refusal === undefined ? {} : { response_refusal });
    expect(screen.queryByRole('status')).toBeNull();
    const submit = screen.getByRole('button', { name: 'Submit Response' });
    expect(submit).toHaveProperty('disabled', true);
    fillQuote();
    expect(submit).toHaveProperty('disabled', false);
    fireEvent.click(submit);
    await screen.findByText('Your nonbinding quote is saved. No further submission is needed.');
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledExactlyOnceWith('request-1', {
      proposal: 'Available dataset for review', proposed_price: 125, proposed_timeline: '2 weeks', client_response_id: expect.any(String),
    }, expect.any(AbortSignal));
  });

  it('uses the data source heading while preserving the request body', () => {
    const request = makeOwnerRequest({ provenance_requirements: 'Documented sources', description: '**Keep detail Markdown**' });
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    expect(screen.getByRole('heading', { name: 'Where the data must come from' })).toBeTruthy();
    expect(screen.getByText('**Keep detail Markdown**')).toBeTruthy();
  });

  it('shows the refusal and disables the anonymous respond entry button', async () => {
    mocks.auth.user = null;
    mocks.auth.isAuthenticated = false;
    const request = makeOwnerRequest({ response_refusal: responseRefusal });
    mocks.getDataRequest.mockResolvedValue(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    await waitFor(() => expect(mocks.getDataRequest).toHaveBeenCalled());
    expect(screen.getByRole('status').textContent).toBe(responseRefusal);
    expect(screen.getByRole('button', { name: 'Log in to Respond' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('link', { name: 'Log in to Respond' })).toBeNull();
  });

  function responseFailure(status: number, detail: unknown) {
    return new AxiosError('Request failed', undefined, undefined, undefined, {
      data: { detail }, status, statusText: 'Failed', headers: {}, config: { headers: new AxiosHeaders() },
    });
  }

  describe('sealed Respond continuity', () => {
    const seller = { ...owner, id: 'supplier-1', role: 'seller' } as const;
    const requestId = 'c41f2250-a373-4921-97ea-4244b01aee33';
    const slot = 'ai-market:continuity:respond-synthetic';
    const submit = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Submit Response' });
    const field = (name: string) => screen.getByRole('textbox', { name });
    const edit = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

    beforeEach(() => {
      sessionStorage.clear();
      localStorage.clear();
      mocks.auth.user = seller;
      mocks.auth.token = 'synthetic-session';
      mocks.getCapabilities.mockReset().mockResolvedValue(capabilities());
    });

    afterEach(() => {
      vi.useRealTimers();
      sessionStorage.clear();
      localStorage.clear();
    });

    function admitted(accountId: string | null = seller.id) {
      const request = makeOwnerRequest({ id: requestId, published_at: '2026-07-31T00:00:00Z' });
      mocks.getDataRequest.mockResolvedValue(request);
      const scope = {
        kind: 'respond' as const, resourceId: requestId, destination: `/requests/${requestId}`,
        flowId: 'respond-synthetic', visitId: 'synthetic-visit', generation: 'synthetic-generation',
      };
      const credential = '7a'.repeat(32);
      const grant = {
        status: 'active' as const, scope, credential, accountId, sessionGeneration: 'session-1',
        startedAt: Date.now(), expiresAt: Date.now() + 60_000, minimumRevision: 0,
      };
      const authorization = vi.fn<RespondAdmission['options']['authorization']>(() => grant);
      let now = grant.startedAt;
      const admission: RespondAdmission = {
        options: { scope, authorization, storage: sessionStorage, now: () => now },
        operation: 'start', credential, key: new Uint8Array(32).fill(45), authOwner: authSessionOwner(),
      };
      function element(operation: RespondAdmission['operation'], initialRequest: DataRequestDetail | null = request, slug = requestId) {
        return (
          <RespondContinuity.Provider value={{ ...admission, operation }}>
            <DataRequestDetailClient slug={slug} initialRequest={initialRequest} />
          </RespondContinuity.Provider>
        );
      }
      async function mount(operation: RespondAdmission['operation'] = 'start', initialRequest: DataRequestDetail | null = request) {
        let view!: ReturnType<typeof render>;
        await act(async () => { view = render(element(operation, initialRequest)); });
        return view;
      }
      return { request, grant, admission, authorization, mount, element, expire: () => { now = grant.expiresAt; } };
    }

    function expectNoSubmission(admission: RespondAdmission) {
      const restored = openRespondCheckpoint({ ...admission, operation: 'restore' }, seller.id, () => true);
      if (restored.status !== 'ready') throw new Error(restored.status);
      expect(restored.snapshot).not.toHaveProperty('confirmation');
      expect(restored.snapshot).not.toHaveProperty('submission');
      restored.checkpoint.release();
    }

    it.each(['empty', 'opened empty', 'edited'] as const)('shows a previously saved own quote with an %s checkpoint draft', async draft => {
      const f = admitted();
      const earlier = { ...savedQuote, request_id: requestId, responder_id: seller.id, client_response_id: crypto.randomUUID() };
      const proposal = '  An independently edited proposal 🧪\n';
      let sealed: string | null = null;
      if (draft !== 'empty') {
        const first = await f.mount();
        fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
        if (draft === 'edited') {
          edit('Proposal', proposal);
          edit('Proposed Price (USD)', '00125.');
          edit('Timeline', '  next week  ');
        }
        sealed = sessionStorage.getItem(slot);
        first.unmount();
      }

      mocks.getDataRequestResponses.mockResolvedValue([earlier]);
      const view = await f.mount(draft === 'empty' ? 'start' : 'restore');
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      expect(screen.getByText(earlier.proposal)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Respond' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry saving receipt' })).toBeNull();
      expect(screen.getByText('0 responses')).toBeTruthy();
      if (draft === 'edited') {
        expect(screen.getByText(/Your draft is preserved and remains unsent/)).toBeTruthy();
        expect(field('Proposal')).toHaveProperty('value', proposal);
        expect(field('Proposed Price (USD)')).toHaveProperty('value', '00125.');
        expect(field('Timeline')).toHaveProperty('value', '  next week  ');
        expect(submit().disabled).toBe(true);
        fireEvent.submit(submit().form!);
      } else {
        expect(screen.queryByRole('button', { name: 'Submit Response' })).toBeNull();
      }
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
      if (sealed) expect(sessionStorage.getItem(slot)).toBe(sealed);

      view.unmount();
      expectNoSubmission(f.admission);
    });

    it.each(['unavailable', 'revoked', 'account changed'] as const)('hides an earlier own quote when authority is %s', async loss => {
      const f = admitted();
      const earlier = { ...savedQuote, request_id: requestId, responder_id: seller.id };
      mocks.getDataRequestResponses.mockResolvedValue([earlier]);
      await f.mount();
      expect(screen.getByText(earlier.proposal)).toBeTruthy();

      await act(async () => {
        if (loss === 'account changed') {
          mocks.auth.user = { ...seller, id: 'supplier-2' };
          advanceAuthSessionOwner(false);
        } else {
          f.authorization.mockReturnValue({ status: loss });
          document.dispatchEvent(new Event('visibilitychange'));
        }
      });
      expect(screen.queryByText(earlier.proposal)).toBeNull();
      expect(screen.queryByText(earlier.id, { exact: false })).toBeNull();
      expect(screen.getByText('Draft recovery is unavailable for this visit.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Respond' })).toBeNull();
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
    });

    it('rechecks admission authority before displaying a late own quote read', async () => {
      const f = admitted();
      const read = deferred<DataRequestResponse[]>();
      mocks.getDataRequestResponses.mockReturnValue(read.promise);
      await f.mount();
      expect(mocks.getDataRequestResponses).toHaveBeenCalledWith(requestId);
      f.authorization.mockReturnValue({ status: 'unavailable' });
      await act(async () => read.resolve([{ ...savedQuote, request_id: requestId, responder_id: seller.id }]));
      expect(screen.queryByText(savedQuote.proposal)).toBeNull();
      expect(screen.getByText('Draft recovery is unavailable for this visit.')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Respond' })).toBeNull();
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
    });

    it('reopens an empty anonymous form and restores exact edits on same-tab replacement and eligible handoff', async () => {
      mocks.auth.user = null;
      mocks.auth.isAuthenticated = false;
      const f = admitted(null);
      let view = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      view.unmount();
      view = await f.mount('restore');
      expect(field('Proposal')).toHaveProperty('value', '');
      expect(screen.queryByRole('button', { name: 'Submit Response' })).toBeNull();
      expect(screen.getByRole('link', { name: 'Log in to Respond' }).getAttribute('href'))
        .toBe(`/login?redirect=${encodeURIComponent(`/requests/${requestId}`)}`);
      edit('Proposal', '  España 中文 synthetic dataset 🧪\n');
      edit('Timeline', '  2 weeks  ');
      edit('Proposed Price (USD)', '00125.');
      const raw = sessionStorage.getItem(slot)!;
      expect(JSON.parse(raw)).toEqual({ version: 1, credential: f.admission.credential, nonce: expect.any(String), ciphertext: expect.any(String) });
      expect(raw).not.toMatch(/España|synthetic dataset|00125\.|2 weeks|2d2d2d2d/);
      expect(sessionStorage.length).toBe(1);
      expect(localStorage.length).toBe(0);
      view.unmount();

      mocks.auth.user = seller;
      mocks.auth.isAuthenticated = true;
      f.grant.accountId = seller.id;
      f.grant.sessionGeneration = 'session-2';
      f.admission.authOwner = advanceAuthSessionOwner(false);
      await f.mount('restore', null);
      expect(field('Proposal')).toHaveProperty('value', '  España 中文 synthetic dataset 🧪\n');
      expect(field('Timeline')).toHaveProperty('value', '  2 weeks  ');
      expect(field('Proposed Price (USD)')).toHaveProperty('value', '00125.');
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
      edit('Proposed Price (USD)', '00125.00');
      mocks.submitDataRequestResponse.mockImplementation(async () => ({ ...keyedQuote(), request_id: requestId }));
      fireEvent.click(submit());
      await screen.findByText('Quote recorded');
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
      expect(mocks.submitDataRequestResponse.mock.calls[0][1]).toMatchObject({
        proposal: 'España 中文 synthetic dataset 🧪', proposed_price: 125, proposed_timeline: '2 weeks',
      });
      expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
    });

    it('recovers a buyer-only draft with the seller capability refusal without issuing a command', async () => {
      mocks.auth.user = { ...seller, role: 'buyer' };
      mocks.getCapabilities.mockResolvedValue(capabilities({
        ...activeCapability, persisted_status: 'not_requested', effective_status: 'not_requested', reason: 'not_requested',
      }));
      const f = admitted();
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      edit('Proposed Price (USD)', '.');
      first.unmount();
      await f.mount('restore');
      expect(screen.getByText('Complete basic seller setup to send a quote.')).toBeTruthy();
      expect(field('Proposal')).toHaveProperty('value', 'Available dataset for review');
      expect(field('Proposed Price (USD)')).toHaveProperty('value', '.');
      expect(submit().disabled).toBe(true);
      fireEvent.submit(submit().form!);
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
    });

    it('seals before dispatch, restores concurrent edits and reconciles a late exact quote after empty reads and a retry refusal', async () => {
      const f = admitted();
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      edit('Proposed Price (USD)', '00125.00');
      const beforeSubmit = sessionStorage.getItem(slot);
      const lost = deferred<never>();
      mocks.submitDataRequestResponse.mockImplementationOnce(() => {
        expect(sessionStorage.getItem(slot)).not.toBe(beforeSubmit);
        return lost.promise;
      });
      fireEvent.click(submit());
      const original = mocks.submitDataRequestResponse.mock.calls[0][1];
      first.unmount();
      const second = await f.mount('restore', null);
      expect(await screen.findByText(/original submission remains unconfirmed/)).toBeTruthy();
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
      await waitFor(() => expect(submit().disabled).toBe(false));
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);

      const refusedRetry = deferred<never>();
      mocks.submitDataRequestResponse.mockReturnValueOnce(refusedRetry.promise);
      fireEvent.click(submit());
      expect(mocks.submitDataRequestResponse.mock.calls[1][1]).toEqual(original);
      edit('Proposal', 'A different unsent dataset proposal');
      edit('Proposed Price (USD)', '125.');
      edit('Timeline', '  later  ');
      await act(async () => refusedRetry.reject(responseFailure(429, { code: 'llm_budget_exhausted' })));
      expect(screen.getByText(/refused the retry.*remains unconfirmed/)).toBeTruthy();
      second.unmount();
      await f.mount('restore');
      expect(field('Proposal')).toHaveProperty('value', 'A different unsent dataset proposal');
      expect(field('Proposed Price (USD)')).toHaveProperty('value', '125.');
      expect(field('Timeline')).toHaveProperty('value', '  later  ');
      expect(submit().disabled).toBe(true);
      fireEvent.submit(submit().form!);
      const exact = { ...keyedQuote(), request_id: requestId, proposal: 'Mediated original proposal' };
      for (const invalid of [
        [{ ...exact, responder_id: owner.id }],
        [{ ...exact, request_id: connectorDraftId }],
        [{ ...exact, client_response_id: null }],
        [{ ...exact, id: 'malformed' }],
        [exact, exact],
      ]) {
        mocks.getDataRequestResponses.mockResolvedValue(invalid);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' })); });
        expect(screen.queryByText('Quote recorded')).toBeNull();
        expect(submit().disabled).toBe(true);
      }
      mocks.getDataRequestResponses.mockResolvedValue([exact]);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' })); });
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      expect(screen.queryByText('0 responses')).toBeNull();
      expect(field('Proposal')).toHaveProperty('value', 'A different unsent dataset proposal');
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(2);
      expect(document.documentElement.outerHTML).not.toContain(original.client_response_id);
      expect(sessionStorage.getItem(slot)).not.toContain(original.client_response_id);
      await act(async () => lost.reject(new Error('Lost original acknowledgement')));
    });

    it.each(['POST', 'own read'] as const)('retries local receipt settlement after quota failure on %s confirmation', async source => {
      const f = admitted();
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      const pending = deferred<DataRequestResponse>();
      mocks.submitDataRequestResponse.mockReturnValueOnce(pending.promise);
      fireEvent.click(submit());
      const exact = { ...keyedQuote(), request_id: requestId };
      const dispatched = sessionStorage.getItem(slot);
      const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Storage quota reached', 'QuotaExceededError');
      });
      if (source === 'POST') {
        await act(async () => pending.resolve(exact));
      } else {
        mocks.getDataRequestResponses.mockResolvedValueOnce([exact]);
        await act(async () => pending.reject(new Error('Lost POST acknowledgement')));
      }
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      expect(screen.getByText(/checkpoint could not be updated/)).toBeTruthy();
      expect(Boolean(screen.queryByText('1 response'))).toBe(source === 'POST');
      expect(sessionStorage.getItem(slot)).toBe(dispatched);
      expect(submit().disabled).toBe(true);
      fireEvent.submit(submit().form!);
      const readCount = mocks.getDataRequestResponses.mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Retry saving receipt' }));
      expect(sessionStorage.getItem(slot)).toBe(dispatched);

      quota.mockRestore();
      if (source === 'own read') {
        edit('Proposal', '  A separate unsent proposal 🧪\n');
        edit('Proposed Price (USD)', '00125.');
        edit('Timeline', '  later  ');
      }
      fireEvent.click(screen.getByRole('button', { name: 'Retry saving receipt' }));
      expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(readCount);
      expect(screen.queryByText(/checkpoint could not be updated/)).toBeNull();
      expect(Boolean(screen.queryByText('1 response'))).toBe(source === 'POST');
      expect(sessionStorage.getItem(slot)).not.toBe(dispatched);

      first.unmount();
      await f.mount('restore');
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      if (source === 'POST') {
        expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
      } else {
        expect(field('Proposal')).toHaveProperty('value', '  A separate unsent proposal 🧪\n');
        expect(field('Proposed Price (USD)')).toHaveProperty('value', '00125.');
        expect(field('Timeline')).toHaveProperty('value', '  later  ');
      }
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
    });

    it('acknowledges the exact sealed receipt when storage commits and then throws', async () => {
      const f = admitted();
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      const pending = deferred<DataRequestResponse>();
      mocks.submitDataRequestResponse.mockReturnValueOnce(pending.promise);
      fireEvent.click(submit());
      edit('Proposed Price (USD)', '.');
      const before = sessionStorage.getItem(slot);
      const setItem = Storage.prototype.setItem;
      const missedAck = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
        setItem.call(this, key, value);
        throw new Error('Lost storage acknowledgement');
      });
      await act(async () => pending.resolve({ ...keyedQuote(), request_id: requestId }));
      expect(missedAck).toHaveBeenCalledTimes(1);
      const sealed = sessionStorage.getItem(slot);
      expect(sealed).not.toBe(before);
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry saving receipt' })).toBeNull();
      expect(field('Proposed Price (USD)')).toHaveProperty('value', '.');
      missedAck.mockRestore();
      act(() => window.dispatchEvent(new Event('pageshow')));
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      first.unmount();
      await f.mount('restore');
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      expect(field('Proposed Price (USD)')).toHaveProperty('value', '.');
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
    });

    it.each(['unavailable', 'revoked'] as const)('suspends a pending local receipt when the admission is %s', async status => {
      const f = admitted();
      await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      const pending = deferred<DataRequestResponse>();
      mocks.submitDataRequestResponse.mockReturnValueOnce(pending.promise);
      fireEvent.click(submit());
      const sealed = sessionStorage.getItem(slot);
      const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
        throw new DOMException('Storage quota reached', 'QuotaExceededError');
      });
      const exact = { ...keyedQuote(), request_id: requestId, proposal: 'The exact saved quote' };
      await act(async () => pending.resolve(exact));
      expect(screen.getByText('Quote recorded')).toBeTruthy();

      f.authorization.mockReturnValue({ status });
      fireEvent.click(screen.getByRole('button', { name: 'Retry saving receipt' }));
      expect(screen.queryByText('Quote recorded')).toBeNull();
      expect(screen.queryByText(exact.proposal)).toBeNull();
      expect(screen.queryByText(exact.id, { exact: false })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry saving receipt' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Submit Response' })).toBeNull();
      const success = 'The submitted quote is saved. Draft recovery is unavailable for this visit.';
      expect(screen.getByText(status === 'unavailable' ? success : 'Draft recovery is unavailable for this visit.')).toBeTruthy();
      expect(storage).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(slot)).toBe(status === 'unavailable' ? sealed : null);
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);

      if (status === 'unavailable') {
        await act(async () => {
          mocks.auth.user = { ...seller, id: 'supplier-2' };
          advanceAuthSessionOwner(false);
        });
        expect(screen.queryByText(success)).toBeNull();
        expect(screen.queryByText(exact.proposal)).toBeNull();
      }
    });

    it('shows the saved quote on a new admission after a pending receipt expires', async () => {
      const f = admitted();
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      const pending = deferred<DataRequestResponse>();
      mocks.submitDataRequestResponse.mockReturnValueOnce(pending.promise);
      fireEvent.click(submit());
      const exact = { ...keyedQuote(), request_id: requestId, proposal: 'The quote saved before expiry' };
      const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
        throw new DOMException('Storage quota reached', 'QuotaExceededError');
      });
      await act(async () => pending.resolve(exact));
      expect(screen.getByRole('button', { name: 'Retry saving receipt' })).toBeTruthy();
      f.expire();
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(sessionStorage.getItem(slot)).toBeNull();
      expect(screen.queryByText(exact.proposal)).toBeNull();
      quota.mockRestore();
      first.unmount();

      mocks.getDataRequestResponses.mockResolvedValue([exact]);
      const expired = await f.mount('restore');
      expect(screen.queryByText(exact.proposal)).toBeNull();
      expired.unmount();

      const next = admitted();
      next.grant.scope.flowId = 'next-respond-admission';
      const nextView = await next.mount();
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      expect(screen.getByText(exact.proposal)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Respond' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry saving receipt' })).toBeNull();
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
      nextView.unmount();
      expectNoSubmission(next.admission);
    });

    it('leaves the count unchanged when a committed receipt cannot be read back on the live handle', async () => {
      const f = admitted();
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      const pending = deferred<DataRequestResponse>();
      mocks.submitDataRequestResponse.mockReturnValueOnce(pending.promise);
      fireEvent.click(submit());
      const exact = { ...keyedQuote(), request_id: requestId, proposal: 'A saved synthetic quote' };
      const setItem = Storage.prototype.setItem;
      const getItem = vi.spyOn(Storage.prototype, 'getItem');
      const missedAck = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(function (this: Storage, key, value) {
        setItem.call(this, key, value);
        getItem.mockImplementationOnce(() => { throw new Error('Storage readback failed'); });
        throw new Error('Lost storage acknowledgement');
      });
      await act(async () => pending.resolve(exact));
      expect(screen.getByText('The submitted quote is saved. Draft recovery is unavailable for this visit.')).toBeTruthy();
      expect(screen.getByText('0 responses')).toBeTruthy();
      expect(screen.queryByText(exact.proposal)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry saving receipt' })).toBeNull();
      getItem.mockRestore();
      missedAck.mockRestore();
      first.unmount();

      mocks.getDataRequestResponses.mockResolvedValue([exact]);
      await f.mount('restore');
      expect(screen.getByText(exact.proposal)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry saving receipt' })).toBeNull();
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
    });

    it('uses the exact own response to settle after remount with an unresolved local receipt', async () => {
      const f = admitted();
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      const pending = deferred<DataRequestResponse>();
      mocks.submitDataRequestResponse.mockReturnValueOnce(pending.promise);
      fireEvent.click(submit());
      edit('Proposed Price (USD)', '125.');
      edit('Timeline', '  later  ');
      const exact = { ...keyedQuote(), request_id: requestId };
      const sealed = sessionStorage.getItem(slot);
      const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Storage quota reached', 'QuotaExceededError');
      });
      await act(async () => pending.resolve(exact));
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      first.unmount();
      quota.mockRestore();

      mocks.getDataRequestResponses.mockRejectedValue(new Error('Read failed'));
      const restored = await f.mount('restore');
      expect(screen.queryByText('Quote recorded')).toBeNull();
      expect(submit().disabled).toBe(true);
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      const check = () => fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
      mocks.getDataRequestResponses.mockResolvedValue([{ ...exact, client_response_id: crypto.randomUUID() }]);
      await act(async () => { check(); });
      expect(screen.queryByText('Quote recorded')).toBeNull();
      expect(screen.getByText('A saved quote already exists for this request.')).toBeTruthy();
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(submit().disabled).toBe(true);

      mocks.getDataRequestResponses.mockResolvedValue([exact]);
      await act(async () => { check(); });
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      expect(sessionStorage.getItem(slot)).not.toBe(sealed);
      expect(field('Proposed Price (USD)')).toHaveProperty('value', '125.');
      expect(field('Timeline')).toHaveProperty('value', '  later  ');
      fireEvent.submit(submit().form!);
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
      restored.unmount();
    });

    it.each(['same seller with stale owner', 'different seller'] as const)('rejects late receipt readback for a %s', async account => {
      const f = admitted();
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      mocks.submitDataRequestResponse.mockRejectedValueOnce(new Error('Lost POST acknowledgement'));
      await act(async () => { fireEvent.click(submit()); });
      first.unmount();

      const restored = await f.mount('restore');
      const saved = deferred<DataRequestResponse[]>();
      mocks.getDataRequestResponses.mockReturnValueOnce(saved.promise);
      fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
      const sealed = sessionStorage.getItem(slot);
      const exact = { ...keyedQuote(), request_id: requestId, responder_id: seller.id };
      await act(async () => {
        if (account === 'different seller') {
          mocks.auth.user = { ...seller, id: 'supplier-2' };
          f.grant.accountId = mocks.auth.user.id;
        }
        advanceAuthSessionOwner(false);
        saved.resolve([exact]);
      });
      expect(screen.queryByText('Quote recorded')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry saving receipt' })).toBeNull();
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
      restored.unmount();
    });

    it.each([
      ['normalized-equivalent', '  Available dataset for review\n', '00125.00', '  2 weeks  '],
      ['different', 'An independently edited dataset proposal', '130.', '  next week  '],
    ])('keeps a confirmation and %s edits through remount and delayed readback', async (_, proposal, price, timeline) => {
      const f = admitted();
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      const pending = deferred<DataRequestResponse>();
      mocks.submitDataRequestResponse.mockReturnValueOnce(pending.promise);
      fireEvent.click(submit());
      const key = mocks.submitDataRequestResponse.mock.calls[0][1].client_response_id;
      edit('Proposal', proposal);
      edit('Proposed Price (USD)', price);
      edit('Timeline', timeline);
      const exact = { ...keyedQuote(), request_id: requestId, responder_id: seller.id, proposal: 'The saved mediated quote' };
      await act(async () => pending.resolve(exact));
      expect(screen.getByText('The saved mediated quote')).toBeTruthy();

      first.unmount();
      const restored = await f.mount('restore');
      expect(screen.getByText('Quote recorded')).toBeTruthy();
      expect(screen.queryByText('The saved mediated quote')).toBeNull();
      expect(field('Proposal')).toHaveProperty('value', proposal);
      expect(field('Proposed Price (USD)')).toHaveProperty('value', price);
      expect(field('Timeline')).toHaveProperty('value', timeline);
      expect(submit().disabled).toBe(true);
      fireEvent.submit(submit().form!);
      for (const row of [
        { ...exact, responder_id: owner.id },
        { ...exact, request_id: connectorDraftId },
        { ...exact, client_response_id: crypto.randomUUID() },
        exact,
      ]) {
        mocks.getDataRequestResponses.mockResolvedValue([row]);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' })); });
        expect(Boolean(screen.queryByText('The saved mediated quote'))).toBe(row === exact);
        expect(submit().disabled).toBe(true);
      }
      expect(field('Proposal')).toHaveProperty('value', proposal);
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
      expect(document.documentElement.outerHTML).not.toContain(key);
      expect(sessionStorage.getItem(slot)).not.toContain(key);

      restored.unmount();
      mocks.getDataRequestResponses.mockResolvedValue([]);
      mocks.auth.user = { ...seller, id: 'supplier-2' };
      f.grant.accountId = mocks.auth.user.id;
      f.admission.authOwner = advanceAuthSessionOwner(false);
      const otherSeller = await f.mount('restore');
      expect(screen.queryByText('Quote recorded')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
      otherSeller.unmount();

      mocks.auth.user = seller;
      f.grant.accountId = seller.id;
      f.admission.authOwner = advanceAuthSessionOwner(false);
      Object.assign(f.grant.scope, {
        resourceId: connectorDraftId, destination: `/requests/${connectorDraftId}`,
      });
      const otherRequest = { ...f.request, id: connectorDraftId };
      mocks.getDataRequest.mockResolvedValue(otherRequest);
      await act(async () => { render(f.element('restore', otherRequest, connectorDraftId)); });
      expect(screen.queryByText('Quote recorded')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
    });

    it.each(['authenticated start', 'anonymous handoff'])('binds an unsent draft to the first seller after %s', async origin => {
      const anonymous = origin === 'anonymous handoff';
      if (anonymous) {
        mocks.auth.user = null;
        mocks.auth.isAuthenticated = false;
      }
      const f = admitted(anonymous ? null : seller.id);
      const first = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      first.unmount();

      async function switchAccount(account: User | null) {
        mocks.auth.user = account;
        mocks.auth.isAuthenticated = account !== null;
        f.grant.accountId = account?.id ?? null;
        f.grant.sessionGeneration += '-next';
        f.admission.authOwner = advanceAuthSessionOwner(false);
        return f.mount('restore');
      }
      const original = await switchAccount(seller);
      expect(field('Proposal')).toHaveProperty('value', 'Available dataset for review');
      const sealed = sessionStorage.getItem(slot);
      expect(sealed).not.toContain(seller.id);
      original.unmount();
      for (const account of [{ ...seller, id: 'supplier-2' }, null]) {
        const denied = await switchAccount(account);
        expect(screen.getByText('Draft recovery is unavailable for this visit.')).toBeTruthy();
        expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
        expect(sessionStorage.getItem(slot)).toBe(sealed);
        denied.unmount();
      }
      await switchAccount(seller);
      expect(field('Proposal')).toHaveProperty('value', 'Available dataset for review');
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
    });

    it('withholds a legacy edited draft with ambiguous ownership', async () => {
      const f = admitted(null);
      const { options, credential, key } = f.admission;
      const old = openCheckpoint(options, 'start', credential, key);
      if (old.status !== 'ready') throw new Error(old.status);
      expect(old.checkpoint.accept({
        type: 'edit-response',
        draft: { proposal: 'Private draft from before account binding', proposedPrice: '', timeline: '', open: true },
      }).status).toBe('accepted');
      old.checkpoint.release();
      const sealed = sessionStorage.getItem(slot);

      f.grant.accountId = seller.id;
      await f.mount('restore');
      expect(screen.getByText('Draft recovery is unavailable for this visit.')).toBeTruthy();
      expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
    });

    it.each(['read', 'edit'] as const)('expires an idle draft at a shorter deadline observed during %s', async operation => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const f = admitted();
      f.admission.options.now = Date.now;
      if (operation === 'read') mocks.getDataRequestResponses.mockRejectedValue(new Error('Offline'));
      await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      const oldGrant = { ...f.grant };
      f.grant.expiresAt = Date.now() + 500;
      if (operation === 'read') {
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
        });
      } else {
        // The authorization cut changes between the read and accept in this edit.
        f.authorization.mockReturnValueOnce(oldGrant);
        edit('Timeline', 'Updated before expiry');
        expect(field('Timeline')).toHaveProperty('value', 'Updated before expiry');
      }
      act(() => vi.advanceTimersByTime(499));
      expect(field('Proposal')).toHaveProperty('value', 'Available dataset for review');
      act(() => vi.advanceTimersByTime(1));
      expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
      expect(screen.getByText('Draft recovery is unavailable for this visit.')).toBeTruthy();
      expect(sessionStorage.getItem(slot)).toBeNull();
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
    });

    it('clears the old timer when a new admission replaces its handle', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const fakeTimers = { setTimeout, clearTimeout };
      const setTimer = vi.fn(setTimeout);
      const clearTimer = vi.fn(clearTimeout);
      Object.assign(globalThis, { setTimeout: setTimer, clearTimeout: clearTimer });
      try {
        const first = admitted();
        first.admission.options.now = Date.now;
        first.grant.expiresAt = Date.now() + 500;
        const view = await first.mount();
        fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
        fillQuote();
        const oldTimer = setTimer.mock.results[setTimer.mock.calls.findIndex(([, delay]) => delay === 500)]?.value;
        expect(oldTimer).toBeDefined();
        const replacement = admitted();
        replacement.admission.options.now = Date.now;
        replacement.grant.scope.flowId = 'replacement';
        await act(async () => { view.rerender(replacement.element('start')); });
        expect(clearTimer).toHaveBeenCalledWith(oldTimer);
        fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
        edit('Proposal', 'Private replacement draft');
        const calls = first.authorization.mock.calls.length;
        act(() => vi.advanceTimersByTime(500));
        expect(first.authorization).toHaveBeenCalledTimes(calls);
        expect(field('Proposal')).toHaveProperty('value', 'Private replacement draft');
        expect(sessionStorage.getItem('ai-market:continuity:replacement')).not.toBeNull();
        expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
        const replacementTimer = setTimer.mock.results[setTimer.mock.calls.findIndex(([, delay]) => delay === 60_000)]?.value;
        expect(replacementTimer).toBeDefined();
        view.unmount();
        expect(clearTimer).toHaveBeenCalledWith(replacementTimer);
      } finally {
        Object.assign(globalThis, fakeTimers);
      }
    });

    it.each(['refused', 'conflict'] as const)('restores a %s outcome without implicit dispatch', async outcome => {
      const f = admitted();
      const view = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      mocks.submitDataRequestResponse.mockRejectedValueOnce(outcome === 'refused'
        ? responseFailure(403, 'Complete basic seller setup') : responseFailure(409, 'client_response_id conflict'));
      await act(async () => { fireEvent.click(submit()); });
      const original = mocks.submitDataRequestResponse.mock.calls[0][1];
      view.unmount();
      const exact = { ...keyedQuote(), request_id: requestId, proposal: 'The exact conflicting quote' };
      if (outcome === 'conflict') {
        mocks.getDataRequestResponses.mockResolvedValue([exact]);
      }
      await f.mount('restore');
      expect(field('Proposal')).toHaveProperty('value', original.proposal);
      expect(screen.queryByText('Quote recorded')).toBeNull();
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
      edit('Proposal', 'A corrected synthetic quote with more detail');
      if (outcome === 'conflict') {
        expect(screen.getByText(exact.proposal)).toBeTruthy();
        const unrelated = { ...exact, client_response_id: crypto.randomUUID(), proposal: 'A quote with an unrelated key' };
        mocks.getDataRequestResponses.mockResolvedValue([unrelated]);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' })); });
        expect(screen.getByText(exact.proposal)).toBeTruthy();
        expect(screen.queryByText(unrelated.proposal)).toBeNull();
        expect(screen.queryByText('Quote recorded')).toBeNull();
        expect(screen.getByText('0 responses')).toBeTruthy();
        expect(submit().disabled).toBe(true);
        fireEvent.submit(submit().form!);
        expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
      } else {
        expect(submit().disabled).toBe(false);
        mocks.submitDataRequestResponse.mockImplementation(async () => ({ ...keyedQuote(), request_id: requestId }));
        fireEvent.click(submit());
        await screen.findByText('Quote recorded');
        expect(mocks.submitDataRequestResponse.mock.calls[1][1].client_response_id).not.toBe(original.client_response_id);
      }
    });

    it('preserves the prior sealed revision on quota failure and refuses to dispatch without a successful seal', async () => {
      const f = admitted();
      const view = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      const sealed = sessionStorage.getItem(slot);
      const quota = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Storage quota reached', 'QuotaExceededError');
      });
      edit('Proposed Price (USD)', '125.');
      expect(field('Proposed Price (USD)')).toHaveProperty('value', '125');
      expect(screen.getByText(/checkpoint could not be updated/)).toBeTruthy();
      fireEvent.submit(submit().form!);
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(slot)).toBe(sealed);
      view.unmount();
      quota.mockRestore();
      await f.mount('restore');
      expect(field('Proposed Price (USD)')).toHaveProperty('value', '125');
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
    });

    it.each(['expiry', 'revocation', 'owner change', 'other resource'] as const)('withholds private state after %s', async loss => {
      const f = admitted();
      const view = await f.mount();
      fireEvent.click(screen.getByRole('button', { name: 'Respond' }));
      fillQuote();
      await act(async () => {
        if (loss === 'expiry') f.expire();
        if (loss === 'revocation') f.authorization.mockReturnValue({ status: 'revoked' });
        if (loss === 'owner change') advanceAuthSessionOwner(false);
        if (loss === 'other resource') mocks.getDataRequest.mockResolvedValue({ ...f.request, id: connectorDraftId });
        if (loss === 'other resource') view.rerender(f.element('restore', null, connectorDraftId));
        else document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
      expect(await screen.findByText('Draft recovery is unavailable for this visit.')).toBeTruthy();
      view.unmount();
      await f.mount('restore', loss === 'other resource' ? null : f.request);
      expect(screen.queryByRole('textbox', { name: 'Proposal' })).toBeNull();
      expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
      if (loss === 'expiry' || loss === 'revocation') expect(sessionStorage.getItem(slot)).toBeNull();
    });
  });

  it.each(['owner', 'refused supplier'])('waits for the authenticated %s projection before Check or Submit', async projection => {
    const publicRequest = makeOwnerRequest({ buyer_id: '' });
    const pending = deferred<DataRequestDetail>();
    if (projection !== 'owner') mocks.auth.user = { ...owner, id: 'supplier-1', role: 'seller' };
    mocks.getDataRequest.mockReturnValue(pending.promise);
    mocks.getDataRequestResponses.mockResolvedValue(projection === 'owner' ? [savedQuote] : []);
    render(<DataRequestDetailClient slug={publicRequest.slug} initialRequest={publicRequest} />);
    fillQuote();
    const submit = screen.getByRole('button', { name: 'Submit Response' });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.submit(submit.closest('form')!);
    expect(screen.queryByRole('button', { name: 'Check saved quotes' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.getDataRequestResponses).not.toHaveBeenCalled();

    await act(async () => pending.resolve(makeOwnerRequest(projection === 'owner' ? {} : { response_refusal: responseRefusal })));
    if (projection === 'owner') {
      expect(screen.getByRole('heading', { name: '1 response' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Submit Response' })).toBeNull();
      expect(screen.queryByText('Quote recorded')).toBeNull();
    } else {
      expect(screen.getByText(responseRefusal)).toBeTruthy();
      expect(submit).toHaveProperty('disabled', true);
      fireEvent.submit(submit.closest('form')!);
    }
    expect(screen.queryByRole('button', { name: 'Check saved quotes' })).toBeNull();
    expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it('only offers Check after a failed list read, with no error while the list is pending', async () => {
    const pending = deferred<typeof savedQuote[]>();
    mocks.auth.user = { ...owner, id: 'supplier-1', role: 'seller' };
    const request = makeOwnerRequest();
    mocks.getDataRequest.mockResolvedValue(request);
    mocks.getDataRequestResponses.mockReturnValueOnce(pending.promise);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fillQuote();
    await waitFor(() => expect(mocks.getDataRequestResponses).toHaveBeenCalledOnce());
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check saved quotes' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', true);
    await act(async () => pending.reject(new Error('Offline')));
    expect(screen.getByRole('alert').textContent).toContain('Saved quotes could not be loaded');
    fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', false));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it('re-reads eligibility when the protected list rotates the token after a public detail projection', async () => {
    const request = makeOwnerRequest({ buyer_id: '' });
    const eligibleRead = deferred<DataRequestDetail>();
    mocks.auth.token = 'expired-test-token';
    mocks.getDataRequest.mockResolvedValueOnce(request).mockReturnValueOnce(eligibleRead.promise);
    mocks.getDataRequestResponses.mockImplementationOnce(async () => {
      mocks.auth.token = 'rotated-test-token';
      return [savedQuote];
    });
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fillQuote();
    await waitFor(() => expect(mocks.getDataRequest).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', true);
    expect(screen.queryByText('Quote recorded')).toBeNull();
    await act(async () => eligibleRead.resolve(makeOwnerRequest()));
    expect(screen.getByRole('heading', { name: '1 response' })).toBeTruthy();
    expect(screen.queryByText('Quote recorded')).toBeNull();
    expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'Expired session', 'Your session needs to be verified', 400],
    [503, { code: 'request_mediation_unavailable', message: 'Response mediation is temporarily unavailable. Please retry.' }, 'temporarily unavailable', 422],
    [429, { code: 'llm_budget_exhausted', message: 'Response mediation budget is exhausted. Please retry later.' }, 'budget is exhausted', 400],
    [400, { code: 'CONTENT_UNAVAILABLE', message: 'Proposal held for review' }, 'Proposal held for review', 400],
    [422, [{ loc: ['body', 'proposal'], msg: 'Revise the original proposal' }], 'Revise the original proposal', 422],
    [404, 'Data request not found', 'Data request not found', 422],
  ] as const)('permits a correction after a %s refusal and an explicit retry refused for content', async (status, detail, guidance, retryStatus) => {
    mocks.submitDataRequestResponse.mockRejectedValueOnce(responseFailure(status, detail))
      .mockRejectedValueOnce(responseFailure(retryStatus, 'Revise the proposal.'))
      .mockImplementationOnce(async () => keyedQuote());
    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    expect((await screen.findByRole('alert')).textContent).toContain(guidance);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
    const submit = await screen.findByRole('button', { name: 'Submit Response' });
    fireEvent.click(submit);
    await screen.findByText(/Revise the proposal/);
    const [first, retry] = mocks.submitDataRequestResponse.mock.calls.map(call => call[1]);
    expect(retry).toBe(first);
    fireEvent.change(screen.getByLabelText('Proposal'), { target: { value: 'The corrected dataset proposal' } });
    expect(submit).toHaveProperty('disabled', false);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(2);
    fireEvent.click(submit);
    await screen.findByText('Quote recorded');
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(3);
    expect(mocks.submitDataRequestResponse.mock.calls[2][1].client_response_id).not.toBe(first.client_response_id);
  });

  it('rechecks eligibility after the 401 recovery read refreshes the session without replaying the POST', async () => {
    mocks.auth.token = 'expired-test-token';
    const { request } = await renderSupplier();
    const projection = deferred<DataRequestDetail>();
    mocks.getDataRequest.mockReturnValueOnce(projection.promise);
    mocks.submitDataRequestResponse.mockRejectedValueOnce(responseFailure(401, 'Expired session'));
    mocks.getDataRequestResponses.mockImplementationOnce(async () => {
      mocks.auth.token = 'rotated-test-token';
      mocks.auth.user = { ...mocks.auth.user!, first_name: 'Refreshed' };
      return [];
    });
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    await waitFor(() => expect(mocks.getDataRequest).toHaveBeenCalledTimes(2));
    const submit = screen.getByRole('button', { name: 'Submit Response' });
    expect(submit).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'Check saved quotes' })).toBeNull();
    fireEvent.submit(submit.closest('form')!);
    await act(async () => projection.resolve({ ...request, response_refusal: responseRefusal }));
    expect(screen.getByText(responseRefusal)).toBeTruthy();
    expect(submit).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Proposal')).toHaveProperty('value', 'Available dataset for review');
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
  });

  it.each([429, 503])('preserves an ambiguous HTTP %s through a pre-replay 422 and allows exact restoration', async status => {
    mocks.submitDataRequestResponse.mockRejectedValueOnce(responseFailure(status, { code: 'upstream_failure', message: 'Try again later' }))
      .mockRejectedValueOnce(responseFailure(422, 'Invalid proposal'))
      .mockRejectedValueOnce(responseFailure(422, 'Invalid proposal'));
    await renderSupplier();
    fillQuote();
    fireEvent.change(screen.getByLabelText('Proposed Price (USD)'), { target: { value: '00125.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    expect(await screen.findByText(/Could not confirm whether your quote was recorded/)).toBeTruthy();
    const submit = await screen.findByRole('button', { name: 'Submit Response' });
    fireEvent.click(submit);
    expect(await screen.findByText(/refused the retry.*original submission remains unconfirmed/)).toBeTruthy();
    await waitFor(() => expect(submit).toHaveProperty('disabled', false));
    fireEvent.change(screen.getByLabelText('Proposed Price (USD)'), { target: { value: '125.' } });
    fireEvent.change(screen.getByLabelText('Timeline'), { target: { value: 'Edited timeline' } });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.submit(submit.closest('form')!);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Restore original values' }));
    expect(screen.getByLabelText('Proposed Price (USD)')).toHaveProperty('value', '00125.00');
    expect(screen.getByLabelText('Timeline')).toHaveProperty('value', '2 weeks');
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(2);
    fireEvent.click(submit);
    await screen.findByText(/refused the retry.*original submission remains unconfirmed/);
    mocks.getDataRequestResponses.mockResolvedValue([keyedQuote()]);
    fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
    await screen.findByText('Quote recorded');
    const [first, retry, restored] = mocks.submitDataRequestResponse.mock.calls.map(call => call[1]);
    expect(retry).toBe(first);
    expect(restored).toBe(first);
  });

  it.each([
    [429, 'llm_budget_exhausted'],
    [503, 'request_mediation_unavailable'],
    [400, 'CONTENT_UNAVAILABLE'],
  ] as const)('reconciles a deferred original after a faster %s retry refusal with one saved answer and one notice decision', async (status, code) => {
    const original = deferred<void>();
    const retry = deferred<never>();
    const answers = new Map<string, ReturnType<typeof keyedQuote>>();
    const stageNoticeDecision = vi.fn();
    function saveAnswer(key: string) {
      const replay = answers.get(key);
      if (replay) return replay;
      const answer = { ...savedQuote, client_response_id: key, proposal: 'The original mediated proposal' };
      answers.set(key, answer);
      stageNoticeDecision(answer.id);
      return answer;
    }
    let originalWrite: Promise<ReturnType<typeof keyedQuote>> | undefined;
    mocks.getDataRequestResponses.mockImplementation(async () => [...answers.values()]);
    mocks.submitDataRequestResponse.mockImplementationOnce(async (_requestId, payload) => {
      originalWrite = original.promise.then(() => saveAnswer(payload.client_response_id));
      throw new Error('Lost original acknowledgement while mediation is pending');
    }).mockReturnValueOnce(retry.promise)
      .mockImplementation(async (_requestId, payload) => saveAnswer(payload.client_response_id));

    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    await screen.findByText(/Could not confirm whether your quote was recorded/);
    const submit = await screen.findByRole('button', { name: 'Submit Response' });
    fireEvent.click(submit);
    fireEvent.change(screen.getByLabelText('Proposal'), { target: { value: 'The corrected dataset proposal' } });
    fireEvent.change(screen.getByLabelText('Proposed Price (USD)'), { target: { value: '125.' } });
    fireEvent.change(screen.getByLabelText('Timeline'), { target: { value: 'Edited timeline' } });
    await act(async () => retry.reject(responseFailure(status, { code, message: 'Mediation refused the retry' })));
    const [first, repeated] = mocks.submitDataRequestResponse.mock.calls.map(call => call[1]);
    expect(repeated).toBe(first);
    expect(await screen.findByText(/refused the retry.*original submission remains unconfirmed/)).toBeTruthy();
    expect(answers.size).toBe(0);
    expect(stageNoticeDecision).not.toHaveBeenCalled();

    const check = screen.getByRole('button', { name: 'Check saved quotes' });
    await act(async () => { fireEvent.click(check); });
    expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(4);
    expect(screen.queryByText('Quote recorded')).toBeNull();
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.submit(submit.closest('form')!);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(2);

    original.resolve();
    await originalWrite;
    fireEvent.click(check);
    await screen.findByText('Quote recorded');
    expect(screen.getByText('The original mediated proposal')).toBeTruthy();
    expect(screen.getByText('The submitted quote is saved. Any edits in the form are unsent.')).toBeTruthy();
    expect(screen.getByLabelText('Proposal')).toHaveProperty('value', 'The corrected dataset proposal');
    expect(screen.getByLabelText('Proposed Price (USD)')).toHaveProperty('value', '125.');
    expect(screen.getByLabelText('Timeline')).toHaveProperty('value', 'Edited timeline');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.submit(submit.closest('form')!);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(2);
    expect([...answers.keys()]).toEqual([first.client_response_id]);
    expect(stageNoticeDecision).toHaveBeenCalledExactlyOnceWith(savedQuote.id);
    expect(document.documentElement.outerHTML).not.toContain(first.client_response_id);
  });

  it('shows structured 403 inline and preserves all quote fields without requiring Stripe for quotes', async () => {
    mocks.submitDataRequestResponse.mockRejectedValue(responseFailure(403, {
      error: 'capability_required', missing_steps: ['company_name', 'stripe_payouts_live'],
    }));
    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Quote not recorded.');
    expect(alert.textContent).toContain('company name');
    expect(alert.textContent).toContain('Nonbinding quotes do not require Stripe');
    expect(screen.getByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', 'Available dataset for review');
    expect(screen.getByRole('textbox', { name: 'Proposed Price (USD)' })).toHaveProperty('value', '125');
    expect(screen.getByRole('textbox', { name: 'Timeline' })).toHaveProperty('value', '2 weeks');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', false));
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
  });

  it('retains the returned ID and status receipt and prevents repeated submit', async () => {
    const post = deferred<typeof savedQuote>();
    mocks.submitDataRequestResponse.mockReturnValue(post.promise);
    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    fireEvent.submit(screen.getByRole('button', { name: 'Submitting...' }).closest('form')!);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledWith('request-1', {
      proposal: 'Available dataset for review', proposed_price: 125, proposed_timeline: '2 weeks', client_response_id: expect.any(String),
    }, expect.any(AbortSignal));
    await act(async () => { post.resolve(keyedQuote()); });
    expect(screen.getByRole('status').textContent).toContain(`Response ID: ${savedQuote.id} · Status: submitted`);
    expect(screen.getByRole('status').textContent).toContain('Timeline: 2 weeks');
    expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', true);
    fireEvent.submit(screen.getByRole('button', { name: 'Submit Response' }).closest('form')!);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
  });

  it('loads a supplier existing response as a receipt on reload, including legacy timeline', async () => {
    mocks.getDataRequestResponses.mockResolvedValue([{ ...savedQuote, proposed_timeline: undefined, timeline: 'legacy timeline' }]);
    await renderSupplier();
    expect(screen.getByRole('status').textContent).toContain(savedQuote.id);
    expect(screen.getByRole('status').textContent).toContain('legacy timeline');
    fillQuote();
    expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', true);
    expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it.each(['network', '409'])('recovers a recorded quote after %s without a second POST', async (outcome) => {
    mocks.submitDataRequestResponse.mockRejectedValue(outcome === '409' ? responseFailure(409, 'Already responded') : new Error('Lost result'));
    await renderSupplier();
    mocks.getDataRequestResponses.mockImplementation(async () => [{ ...keyedQuote(), proposal: 'Mediated proposal' }]);
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    expect((await screen.findByRole('status')).textContent).toContain(savedQuote.id);
    expect(screen.getByText('Mediated proposal')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', true);
  });

  it('keeps an uncertain failure retryable and lets the supplier check saved quotes', async () => {
    mocks.submitDataRequestResponse.mockRejectedValue(new Error('Lost result'));
    await renderSupplier();
    mocks.getDataRequestResponses.mockRejectedValue(new Error('Offline'));
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not confirm whether your quote was recorded');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', false));
    expect(screen.getByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', 'Available dataset for review');
    mocks.getDataRequestResponses.mockResolvedValue([keyedQuote()]);
    fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
    expect((await screen.findByRole('status')).textContent).toContain(savedQuote.id);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
  });

  it('shows validation details as a definite rejection', async () => {
    mocks.submitDataRequestResponse.mockRejectedValue(responseFailure(422, [{ loc: ['body', 'proposed_timeline'], msg: 'Timeline is too long' }]));
    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Quote not recorded. Timeline is too long');
  });

  it.each([
    ['Proposal', `  ${'🛰'.repeat(19)}  `, /20 to 5,000 characters for the proposal/],
    ['Proposal', 'a'.repeat(5001), /20 to 5,000 characters for the proposal/],
    ['Timeline', 'a'.repeat(101), /up to 100 characters for the timeline/],
  ] as const)('rejects invalid %s length before posting and lets the supplier correct it (%#)', async (field, invalid, guidance) => {
    mocks.submitDataRequestResponse.mockImplementation(async () => keyedQuote());
    await renderSupplier();
    fillQuote();
    const input = screen.getByLabelText(field);
    const original = (input as HTMLInputElement | HTMLTextAreaElement).value;
    fireEvent.change(input, { target: { value: invalid } });
    const submit = screen.getByRole('button', { name: 'Submit Response' });
    fireEvent.submit(submit.closest('form')!);
    expect(screen.getByRole('alert').textContent).toMatch(guidance);
    expect(input).toHaveProperty('value', invalid);
    expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: original } });
    fireEvent.click(submit);
    await screen.findByText('Quote recorded');
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
  });

  it.each([
    [20, '   ', undefined],
    [5000, `  ${'🛰'.repeat(100)}  `, '🛰'.repeat(100)],
  ] as const)('accepts a trimmed %s-code-point proposal with an optional bounded timeline', async (size, enteredTimeline, payloadTimeline) => {
    mocks.submitDataRequestResponse.mockImplementation(async () => keyedQuote());
    await renderSupplier();
    const proposal = '🛰'.repeat(size);
    fireEvent.change(screen.getByLabelText('Proposal'), { target: { value: `  ${proposal}  ` } });
    fireEvent.change(screen.getByLabelText('Timeline'), { target: { value: enteredTimeline } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    await screen.findByText('Quote recorded');
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledExactlyOnceWith('request-1', expect.objectContaining({
      proposal, proposed_timeline: payloadTimeline,
    }), expect.any(AbortSignal));
  });

  it.each(['legacy', 'unrelated', 'wrong request', 'wrong actor', 'duplicate', 'malformed'] as const)(
    'keeps a lost submission unconfirmed when the readback is %s', async shape => {
      mocks.submitDataRequestResponse.mockRejectedValue(new Error('Lost result'));
      await renderSupplier();
      mocks.getDataRequestResponses.mockImplementation(async () => {
        const quote = keyedQuote();
        switch (shape) {
          case 'legacy': return [savedQuote];
          case 'unrelated': return [{ ...quote, client_response_id: savedQuote.id }];
          case 'wrong request': return [{ ...quote, request_id: 'other-request' }];
          case 'wrong actor': return [{ ...quote, responder_id: 'other-seller' }];
          case 'duplicate': return [quote, quote];
          case 'malformed': return [{ ...quote, id: '' }];
        }
      });
      fillQuote();
      fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
      await waitFor(() => expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(2));
      expect((await screen.findByRole('alert')).textContent).toContain('Could not confirm');
      expect(screen.queryByText('Quote recorded')).toBeNull();
      expect(screen.getByLabelText('Proposal')).toHaveProperty('value', 'Available dataset for review');
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
    },
  );

  it('only retries a lost command explicitly and with the exact original payload', async () => {
    mocks.submitDataRequestResponse.mockRejectedValueOnce(new Error('Lost result'))
      .mockImplementationOnce(async () => keyedQuote());
    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    const submit = await screen.findByRole('button', { name: 'Submit Response' });
    const first = mocks.submitDataRequestResponse.mock.calls[0][1];
    const price = screen.getByLabelText('Proposed Price (USD)');
    fireEvent.change(price, { target: { value: '125.' } });
    expect(price).toHaveProperty('value', '125.');
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.submit(submit.closest('form')!);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();

    fireEvent.change(price, { target: { value: '125' } });
    fireEvent.click(submit);
    await screen.findByText('Quote recorded');
    expect(mocks.submitDataRequestResponse.mock.calls[1][1]).toBe(first);
    expect(document.documentElement.outerHTML).not.toContain(first.client_response_id);
    expect(window.location.href).not.toContain(first.client_response_id);
    expect(JSON.stringify({ ...sessionStorage, ...localStorage })).not.toContain(first.client_response_id);
  });

  it.each([
    ['keyed retry', 0],
    ['keyed retry', 1],
    ['exact GET', 0],
    ['exact GET', 1],
  ] as const)('recovered quote does not display a contradictory zero response count (%s, count %i)', async (recovery, response_count) => {
    mocks.submitDataRequestResponse.mockRejectedValueOnce(new Error('Lost result'));
    const { request } = await renderSupplier({ response_count });
    const countLabel = response_count === 0 ? '0 responses' : '1 response';
    fillQuote();
    const submit = screen.getByRole('button', { name: 'Submit Response' });
    fireEvent.click(submit);
    const check = await screen.findByRole('button', { name: 'Check saved quotes' });
    await waitFor(() => expect(check).toHaveProperty('disabled', false));
    expect(screen.getByText(countLabel)).toBeTruthy();
    expect(screen.queryByText('Quote recorded')).toBeNull();
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
    expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(2);

    if (recovery === 'keyed retry') {
      mocks.submitDataRequestResponse.mockResolvedValueOnce(keyedQuote());
      fireEvent.click(submit);
    } else {
      mocks.getDataRequestResponses.mockResolvedValueOnce([keyedQuote()]);
      fireEvent.click(check);
    }

    expect(await screen.findByText('Quote recorded')).toBeTruthy();
    expect(screen.queryAllByText(/^\d+ responses?$/).map(element => element.textContent))
      .toEqual(response_count === 0 ? [] : [countLabel]);
    expect(mocks.getDataRequest).toHaveBeenCalledExactlyOnceWith(request.slug);
    expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(recovery === 'keyed retry' ? 2 : 3);
    if (recovery === 'keyed retry') {
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(2);
      expect(mocks.submitDataRequestResponse.mock.calls[1][1]).toBe(mocks.submitDataRequestResponse.mock.calls[0][1]);
    } else {
      expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
    }
  });

  it('keeps entered strings on a hold and assigns a fresh key after editing a refused quote', async () => {
    mocks.submitDataRequestResponse.mockRejectedValueOnce(responseFailure(400, { message: 'Proposal held for review' }))
      .mockImplementationOnce(async () => keyedQuote());
    await renderSupplier();
    fillQuote();
    const price = screen.getByLabelText('Proposed Price (USD)');
    fireEvent.change(price, { target: { value: '125.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    expect(price).toHaveProperty('value', '125.');
    expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
    fireEvent.change(price, { target: { value: '00125.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Proposal held for review');
    expect(price).toHaveProperty('value', '00125.00');
    expect(mocks.getDataRequestResponses).toHaveBeenCalledOnce();

    fireEvent.change(screen.getByLabelText('Timeline'), { target: { value: ' 3 weeks ' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Submit Response' }));
    await screen.findByText('Quote recorded');
    const [first, second] = mocks.submitDataRequestResponse.mock.calls.map(call => call[1]);
    expect(first.client_response_id).not.toBe(second.client_response_id);
    expect(second.proposed_timeline).toBe('3 weeks');
  });

  it('preserves edits made during an in-flight write when the original is confirmed', async () => {
    const post = deferred<ReturnType<typeof keyedQuote>>();
    mocks.submitDataRequestResponse.mockReturnValue(post.promise);
    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    fireEvent.change(screen.getByLabelText('Proposed Price (USD)'), { target: { value: '.' } });
    await act(async () => { post.resolve(keyedQuote()); });
    expect(screen.getByText('The submitted quote is saved. Any edits in the form are unsent.')).toBeTruthy();
    expect(screen.getByLabelText('Proposed Price (USD)')).toHaveProperty('value', '.');
    expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', true);
  });

  it('shows the scoped saved row after a key conflict without confirming the attempted quote', async () => {
    mocks.submitDataRequestResponse.mockRejectedValue(responseFailure(409, 'Conflicting response already exists for this client_response_id'));
    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    await screen.findByText('The service could not match this submission to a saved quote. Your entered quote is preserved.');
    await waitFor(() => expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(2));
    const submit = await screen.findByRole('button', { name: 'Submit Response' });
    expect(submit).toHaveProperty('disabled', false);
    const exact = { ...keyedQuote(), proposal: 'The existing saved proposal' };
    const unrelated = { ...savedQuote, id: connectorDraftId.replace(/1$/, '2'), proposal: 'Another proposal' };
    mocks.getDataRequestResponses.mockResolvedValue([exact, unrelated]);
    fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
    expect(await screen.findByText('Existing saved quote')).toBeTruthy();
    expect(screen.getByText('The existing saved proposal')).toBeTruthy();
    expect(screen.queryByText('Another proposal')).toBeNull();
    expect(screen.queryByText('Quote recorded')).toBeNull();
    expect(screen.getByLabelText('Proposal')).toHaveProperty('value', 'Available dataset for review');
    expect(submit).toHaveProperty('disabled', true);
    mocks.getDataRequestResponses.mockResolvedValue([]);
    fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
    await waitFor(() => expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(4));
    expect(screen.getByText('Existing saved quote')).toBeTruthy();
    expect(document.documentElement.outerHTML).not.toContain(exact.client_response_id);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
  });

  it('keeps an unrelated saved row as a duplicate guard without treating it as conflict readback', async () => {
    mocks.submitDataRequestResponse.mockRejectedValue(responseFailure(409, 'Conflicting response already exists for this client_response_id'));
    await renderSupplier();
    mocks.getDataRequestResponses.mockResolvedValueOnce([savedQuote]).mockResolvedValue([]);
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    await screen.findByText('A saved quote already exists for this request.');
    fireEvent.click(screen.getByRole('button', { name: 'Check saved quotes' }));
    await waitFor(() => expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(3));
    expect(screen.queryByText('Existing saved quote')).toBeNull();
    expect(screen.queryByText('Quote recorded')).toBeNull();
    expect(screen.getByText('A saved quote already exists for this request.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', true);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
  });

  it('preserves every draft field entered before a transient first detail read failure', async () => {
    const request = makeOwnerRequest();
    const pending = deferred<DataRequestDetail>();
    mocks.auth.user = { ...owner, id: 'supplier-1', role: 'seller' };
    mocks.getDataRequest.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fillQuote();
    fireEvent.change(screen.getByLabelText('Proposed Price (USD)'), { target: { value: '125.' } });
    await act(async () => pending.reject(responseFailure(503, 'Unavailable')));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByLabelText('Proposal')).toHaveProperty('value', 'Available dataset for review');
    expect(screen.getByLabelText('Proposed Price (USD)')).toHaveProperty('value', '125.');
    expect(screen.getByLabelText('Timeline')).toHaveProperty('value', '2 weeks');
    expect(mocks.submitDataRequestResponse).not.toHaveBeenCalled();
  });

  it.each(['same request', 'replacement'])('handles a failed same-account refresh followed by the %s', async resource => {
    mocks.submitDataRequestResponse.mockRejectedValueOnce(new Error('Lost result')).mockImplementationOnce(async () => keyedQuote());
    const { request, rerender } = await renderSupplier();
    fillQuote();
    fireEvent.change(screen.getByLabelText('Proposed Price (USD)'), { target: { value: '00125.00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    await screen.findByText(/Could not confirm whether your quote was recorded/);
    const original = mocks.submitDataRequestResponse.mock.calls[0][1];
    fireEvent.change(screen.getByLabelText('Proposed Price (USD)'), { target: { value: '125.' } });
    mocks.getDataRequest.mockRejectedValueOnce(responseFailure(503, 'Unavailable')).mockResolvedValueOnce(
      resource === 'same request' ? request : { ...request, id: 'replacement-request' },
    );
    mocks.auth.user = { ...mocks.auth.user!, first_name: 'Refreshed' };
    rerender(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    const proposal = await screen.findByLabelText('Proposal');
    const submit = screen.getByRole('button', { name: 'Submit Response' });
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
    if (resource === 'same request') {
      expect(proposal).toHaveProperty('value', 'Available dataset for review');
      expect(screen.getByLabelText('Proposed Price (USD)')).toHaveProperty('value', '125.');
      expect(screen.getByLabelText('Timeline')).toHaveProperty('value', '2 weeks');
      expect(submit).toHaveProperty('disabled', true);
      fireEvent.click(screen.getByRole('button', { name: 'Restore original values' }));
      expect(screen.getByLabelText('Proposed Price (USD)')).toHaveProperty('value', '00125.00');
      fireEvent.click(submit);
      await screen.findByText('Quote recorded');
      expect(mocks.submitDataRequestResponse.mock.calls[1][1]).toBe(original);
    } else {
      expect(proposal).toHaveProperty('value', '');
      expect(screen.queryByRole('alert')).toBeNull();
      fillQuote();
      fireEvent.click(submit);
      const [id, payload] = mocks.submitDataRequestResponse.mock.calls[1];
      expect(id).toBe('replacement-request');
      expect(payload.client_response_id).not.toBe(original.client_response_id);
    }
  });

  it('retains the confirmed receipt and duplicate guard over a failed same-request refresh', async () => {
    mocks.submitDataRequestResponse.mockImplementationOnce(async () => keyedQuote());
    const { request, rerender } = await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    await screen.findByText('Quote recorded');
    mocks.getDataRequest.mockRejectedValueOnce(responseFailure(503, 'Unavailable'));
    mocks.auth.user = { ...mocks.auth.user!, first_name: 'Refreshed' };
    rerender(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Quote recorded')).toBeTruthy();
    fillQuote();
    const submit = screen.getByRole('button', { name: 'Submit Response' });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.submit(submit.closest('form')!);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
  });

  it('retires the submission and draft on same-account session replacement without another POST', async () => {
    const post = deferred<ReturnType<typeof keyedQuote>>();
    mocks.submitDataRequestResponse.mockReturnValue(post.promise);
    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    const signal = mocks.submitDataRequestResponse.mock.calls[0][2] as AbortSignal;
    await act(async () => { advanceAuthSessionOwner(false); });
    await act(async () => { post.resolve(keyedQuote()); });
    expect(signal.aborted).toBe(true);
    expect(screen.queryByText('Quote recorded')).toBeNull();
    expect(screen.getByLabelText('Proposal')).toHaveProperty('value', '');
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledOnce();
  });

  it('renders an owner draft and its open action after the authenticated fetch succeeds', async () => {
    const draft = makeDraft();
    mocks.getDataRequest.mockResolvedValue(draft);
    mocks.publishDataRequest.mockResolvedValue(makeOwnerRequest());

    render(<DataRequestDetailClient slug={draft.slug} initialRequest={null} />);

    expect(await screen.findByRole('heading', { name: draft.title })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open request' }));
    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(
        'Your request is open. Review the public visibility step below.',
        'success'
      );
    });
    expect(mocks.getDataRequest).toHaveBeenCalledWith(draft.slug);
  });

  it('renders an explicit not-found state with a requests link for an authoritative 404', async () => {
    mocks.getDataRequest.mockRejectedValue(responseFailure(404, 'Not found'));

    render(<DataRequestDetailClient slug="missing-request" initialRequest={null} />);

    expect(await screen.findByRole('heading', { name: 'Request not found' })).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Browse Requests' }).getAttribute('href')).toBe('/requests');
    await waitFor(() => {
      expect(mocks.getDataRequest).toHaveBeenCalledWith('missing-request');
    });
  });

  it.each([
    ['network', new AxiosError('Network Error')],
    ['500', responseFailure(500, 'Internal error')],
    ['429', responseFailure(429, 'Rate limited')],
    ['unknown not-found text', new Error('not found')],
    ['malformed error', { response: { status: 404 }, message: 'not found' }],
    ['empty error', null],
    ['malformed gone', { response: { status: 410 } }],
    ['unknown gone text', new Error('410 Gone')],
  ])('shows unavailable for %s without inferring absence or retrying automatically', async (_, error) => {
    mocks.getDataRequest.mockRejectedValue(error);
    render(<DataRequestDetailClient slug="existing-request" initialRequest={makeOwnerRequest()} />);
    expect(await screen.findByRole('heading', { name: 'Request could not be loaded' })).not.toBeNull();
    expect(screen.queryByText(/removed or does not exist/)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Buyer Request' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit request' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make this request public' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Browse Requests' }).getAttribute('href')).toBe('/requests');
    expect(mocks.getDataRequest).toHaveBeenCalledTimes(1);
  });

  it('keeps forbidden reads generic without revealing private reasons', async () => {
    mocks.getDataRequest.mockRejectedValue(responseFailure(403, 'Private owner-only draft'));
    render(<DataRequestDetailClient slug="private-request" initialRequest={null} />);
    expect(await screen.findByRole('heading', { name: 'Request not found' })).not.toBeNull();
    expect(screen.queryByText(/Private owner-only/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('explicitly retries the same request with normal scoped reads, handles repeated failure, then clears the error on success', async () => {
    const pending = deferred<DataRequestDetail>();
    const draft = makeDraft();
    mocks.getDataRequest.mockRejectedValueOnce(new Error('Offline')).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(draft);
    render(<DataRequestDetailClient slug={draft.slug} initialRequest={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('heading', { name: draft.title })).toBeNull();
    expect(mocks.getDataRequest).toHaveBeenCalledTimes(2);
    await act(async () => { pending.reject(responseFailure(500, 'Unavailable')); });
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: draft.title })).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText(/temporarily unavailable/)).toBeNull();
    expect(mocks.getDataRequest.mock.calls).toEqual([[draft.slug], [draft.slug], [draft.slug]]);
    expect(mocks.getDataRequestResponses.mock.calls).toEqual([[draft.id]]);
    for (const api of [mocks.updateDataRequest, mocks.publishDataRequest,
      mocks.confirmDataRequestPublication, mocks.withdrawDataRequestPublication,
      mocks.deleteDataRequest, mocks.submitDataRequestResponse]) expect(api).not.toHaveBeenCalled();
  });

  it.each(['slug', 'user'] as const)('clears unavailable on %s change and ignores stale initial rejection', async (transition) => {
    const pending = deferred<DataRequestDetail>();
    mocks.getDataRequest.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(makeOwnerRequest());
    const view = render(<DataRequestDetailClient slug="old-request" initialRequest={null} />);
    if (transition === 'user') mocks.auth.user = { ...owner, id: 'other-buyer' };
    view.rerender(<DataRequestDetailClient slug={transition === 'slug' ? 'buyer-request' : 'old-request'} initialRequest={null} />);
    expect(await screen.findByRole('heading', { name: 'Buyer Request' })).not.toBeNull();
    await act(async () => { pending.reject(new Error('Old read failed')); });
    expect(screen.getByRole('heading', { name: 'Buyer Request' })).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it.each([['slug', 'success'], ['slug', 'failure'], ['user', 'success'], ['user', 'failure'], ['slug', 'gone'], ['user', 'gone']] as const)('ignores stale retry %s/%s after context change', async (transition, outcome) => {
    const pending = deferred<DataRequestDetail>();
    mocks.getDataRequest.mockRejectedValueOnce(new Error('Offline')).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(makeOwnerRequest());
    const view = render(<DataRequestDetailClient slug="old-request" initialRequest={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    if (transition === 'user') mocks.auth.user = { ...owner, id: 'other-buyer' };
    view.rerender(<DataRequestDetailClient slug={transition === 'slug' ? 'buyer-request' : 'old-request'} initialRequest={null} />);
    expect(await screen.findByRole('heading', { name: 'Buyer Request' })).not.toBeNull();
    await act(async () => {
      if (outcome === 'success') pending.resolve(makeDraft());
      else pending.reject(outcome === 'gone' ? responseFailure(410, 'Old private reason') : new Error('Old retry failed'));
    });
    expect(screen.queryByRole('heading', { name: 'Request no longer available' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Private Draft Request' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Buyer Request' })).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  function expectNoWrites() {
    for (const api of [mocks.updateDataRequest, mocks.publishDataRequest,
      mocks.confirmDataRequestPublication, mocks.withdrawDataRequestPublication,
      mocks.deleteDataRequest, mocks.submitDataRequestResponse]) expect(api).not.toHaveBeenCalled();
  }

  it.each(['initial', 'retry'] as const)('shows definitive generic unavailability for Axios 410 on %s read', async (phase) => {
    const gone = responseFailure(410, 'Private owner-only publication reason');
    if (phase === 'retry') mocks.getDataRequest.mockRejectedValueOnce(new Error('Offline'));
    mocks.getDataRequest.mockRejectedValue(gone);
    render(<DataRequestDetailClient slug="gone-request" initialRequest={makeOwnerRequest()} />);
    if (phase === 'retry') fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Request no longer available' })).not.toBeNull();
    expect(screen.queryByText(/temporarily unavailable|Private owner-only|removed or does not exist/)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('link', { name: 'Browse Requests' }).getAttribute('href')).toBe('/requests');
    expect(mocks.getDataRequest.mock.calls).toEqual(Array.from({ length: phase === 'retry' ? 2 : 1 }, () => ['gone-request']));
    expect(mocks.getDataRequestResponses).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it.each(['slug', 'user'] as const)('clears gone and saved responses on %s change', async (transition) => {
    const request = makeOwnerRequest();
    mocks.auth.user = { ...owner, id: 'supplier-1', role: 'seller' };
    mocks.getDataRequest.mockResolvedValueOnce(request).mockRejectedValueOnce(responseFailure(410, 'Private reason'))
      .mockResolvedValueOnce(request);
    mocks.getDataRequestResponses.mockResolvedValueOnce([savedQuote]).mockResolvedValueOnce([]);
    const view = render(<DataRequestDetailClient slug="old-request" initialRequest={null} />);
    expect((await screen.findByRole('status')).textContent).toContain(savedQuote.id);
    // A real account/slug transition starts the gone read, then another restores normal reads.
    if (transition === 'user') mocks.auth.user = { ...owner, id: 'supplier-2', role: 'seller' };
    view.rerender(<DataRequestDetailClient slug={transition === 'slug' ? 'gone-request' : 'old-request'} initialRequest={null} />);
    expect(await screen.findByRole('heading', { name: 'Request no longer available' })).not.toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    if (transition === 'user') mocks.auth.user = { ...owner, id: 'supplier-3', role: 'seller' };
    view.rerender(<DataRequestDetailClient slug={transition === 'slug' ? 'new-request' : 'old-request'} initialRequest={null} />);
    expect(await screen.findByRole('heading', { name: request.title })).not.toBeNull();
    expect(screen.queryByText(/Request no longer available|Private reason/)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expectNoWrites();
  });

  it.each([
    { role: 'supplier', response_count: undefined },
    { role: 'owner', response_count: undefined },
    { role: 'owner', response_count: 2 },
  ])('restores saved $role responses after detail retry with aggregate $response_count', async ({ role, response_count }) => {
    const request = makeOwnerRequest({ status: 'responses_received', response_count });
    if (role === 'supplier') mocks.auth.user = { ...owner, id: 'supplier-1', role: 'seller' };
    const responsesRead = deferred<typeof savedQuote[]>();
    mocks.getDataRequest.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(request);
    mocks.getDataRequestResponses.mockReturnValueOnce(responsesRead.promise);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mocks.getDataRequestResponses.mock.calls).toEqual([[request.id]]));
    expect(screen.queryByRole('button', { name: 'Submit Response' })).toBeNull();
    await act(async () => { responsesRead.resolve([savedQuote]); });
    if (role === 'supplier') {
      expect((await screen.findByRole('status')).textContent).toContain(`Response ID: ${savedQuote.id} · Status: submitted`);
      expect(screen.getByText('responses received')).toBeTruthy();
      expect(screen.queryByText(/^\d+ responses?$/)).toBeNull();
      fillQuote();
      expect(screen.getByRole('button', { name: 'Submit Response' })).toHaveProperty('disabled', true);
      fireEvent.submit(screen.getByRole('button', { name: 'Submit Response' }).closest('form')!);
    } else {
      expect(await screen.findByRole('heading', { name: '1 response' })).not.toBeNull();
      expect(screen.getAllByText(/^\d+ responses?$/)).toHaveLength(1);
      expect(screen.queryByText('responses received')).toBeNull();
      expect(screen.queryByText('Open for responses')).toBeNull();
      expect(screen.getByText(savedQuote.proposal)).not.toBeNull();
      expect(screen.getByText('submitted')).not.toBeNull();
    }
    expect(mocks.getDataRequest.mock.calls).toEqual([[request.slug], [request.slug]]);
    expectNoWrites();
  });

  it('preserves existing response-read failure behavior after detail recovery without replaying a write', async () => {
    mocks.auth.user = { ...owner, id: 'supplier-1', role: 'seller' };
    const request = makeOwnerRequest();
    mocks.getDataRequest.mockRejectedValueOnce(new Error('Offline')).mockResolvedValueOnce(request);
    mocks.getDataRequestResponses.mockRejectedValueOnce(new Error('Response read offline'));
    render(<DataRequestDetailClient slug={request.slug} initialRequest={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: request.title })).not.toBeNull();
    expect(mocks.getDataRequestResponses.mock.calls).toEqual([[request.id]]);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/No saved quotes|Quote not recorded|Quote recorded/)).toBeNull();
    expectNoWrites();
  });

  it('shows the authoritative reason and confirms the exact current request text', async () => {
    const request = makeOwnerRequest({
      currency: 'EUR',
      regulatory_requirements: ['GDPR'],
    });
    const updated = makeOwnerRequest({
      currency: 'EUR',
      regulatory_requirements: ['GDPR'],
      public_consent_status: 'consented',
      publication_decision: 'eligible',
      publication_reason: 'eligible',
      publication_decision_version: 2,
      publication_next_action: 'Published automatically.',
    });
    mocks.getDataRequest.mockResolvedValue(request);
    mocks.confirmDataRequestPublication.mockResolvedValue(updated);

    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    expect(await screen.findByText('Public visibility: Private')).not.toBeNull();
    expect(screen.getByText('GDPR')).not.toBeNull();
    expect(screen.getByText('Currency: EUR')).not.toBeNull();
    expect(screen.getByText('Confirm the current public text for publication.')).not.toBeNull();
    expect(screen.getByText('Reason: public consent required')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Make this request public' }));

    await waitFor(() => {
      expect(mocks.confirmDataRequestPublication).toHaveBeenCalledWith(
        request.id,
        'a'.repeat(64),
        'request-publication-v1'
      );
    });
    expect(await screen.findByText('Public visibility: Public')).not.toBeNull();
  });

  it('lets a contact-blocked owner correct every public text field, then explicitly confirms the returned hash', async () => {
    const request = makeOwnerRequest({
      title: 'Email buyer@example.com',
      description: 'Please email buyer@example.com for the dataset.',
      categories: ['buyer@example.com'],
      format_preferences: ['buyer@example.com'],
      regulatory_requirements: ['buyer@example.com'],
      provenance_requirements: 'Contact buyer@example.com',
      publication_reason: 'contact_or_personal_data_detected',
      publication_next_action: 'Remove contact details and confirm the public text.',
    });
    const corrected = makeOwnerRequest({
      title: 'Healthcare dataset request',
      description: 'Seeking an anonymized healthcare dataset for research.',
      categories: ['healthcare'],
      format_preferences: ['csv'],
      regulatory_requirements: ['GDPR'],
      provenance_requirements: 'Documented sources',
      public_content_hash: 'b'.repeat(64),
      publication_reason: 'public_content_changed',
      publication_next_action: 'Confirm the newly saved public text.',
    });
    mocks.getDataRequest.mockResolvedValue(request);
    mocks.updateDataRequest.mockResolvedValue(corrected);
    mocks.confirmDataRequestPublication.mockResolvedValue({
      ...corrected,
      public_consent_status: 'consented',
      publication_decision: 'eligible',
      publication_reason: 'eligible',
    });

    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit request' }));
    expect(screen.queryByRole('button', { name: 'Make this request public' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: corrected.title } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: corrected.description } });
    const categories = screen.getByRole('textbox', { name: 'Categories', description: /Real estate/ });
    expect(categories.getAttribute('aria-describedby')).toBe('edit-request-categories-hint');
    fireEvent.change(categories, { target: { value: 'Healthcare, HEALTHCARE' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Preferred Formats' }), { target: { value: 'csv' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Regulatory Requirements' }), { target: { value: 'GDPR' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Where the data must come from (optional)' }), { target: { value: 'Documented sources' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(mocks.updateDataRequest).toHaveBeenCalledWith(request.id, {
        title: 'Healthcare dataset request',
        description: 'Seeking an anonymized healthcare dataset for research.',
        categories: ['healthcare'],
        format_preferences: ['csv'],
        regulatory_requirements: ['GDPR'],
        provenance_requirements: 'Documented sources',
      });
    });
    expect(await screen.findByRole('heading', { name: corrected.title })).not.toBeNull();
    expect(screen.getByText('Confirm the newly saved public text.')).not.toBeNull();
    expect(screen.getByText('Reason: public content changed')).not.toBeNull();
    expect(mocks.confirmDataRequestPublication).not.toHaveBeenCalled();
    expect(mocks.publishDataRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Make this request public' }));
    await waitFor(() => {
      expect(mocks.confirmDataRequestPublication).toHaveBeenCalledWith(
        request.id, 'b'.repeat(64), 'request-publication-v1'
      );
    });
  });

  it('keeps the saved text and fresh consent hash when a pre-edit GET finishes after PATCH', async () => {
    const old = makeOwnerRequest({
      title: 'Old public request',
      public_consent_status: 'consented',
      publication_decision: 'eligible',
      publication_reason: 'eligible',
    });
    const saved = makeOwnerRequest({
      title: 'Corrected request',
      description: 'Corrected public description for this request.',
      public_content_hash: 'b'.repeat(64),
      publication_reason: 'public_content_changed',
      publication_next_action: 'Confirm the newly saved public text.',
    });
    let finishGet!: (value: DataRequestDetail) => void;
    let finishPatch!: (value: DataRequestDetail) => void;
    mocks.getDataRequest.mockReturnValue(new Promise<DataRequestDetail>((resolve) => { finishGet = resolve; }));
    mocks.updateDataRequest.mockReturnValue(new Promise<DataRequestDetail>((resolve) => { finishPatch = resolve; }));
    mocks.confirmDataRequestPublication.mockResolvedValue(saved);

    render(<DataRequestDetailClient slug={old.slug} initialRequest={old} />);
    await waitFor(() => expect(mocks.getDataRequest).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Edit request' }));
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make this request private' })).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: saved.title } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), { target: { value: saved.description } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByRole('button', { name: 'Saving...' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make this request private' })).toBeNull();
    await act(async () => { finishPatch(saved); });
    expect(await screen.findByRole('heading', { name: saved.title })).not.toBeNull();
    await act(async () => { finishGet(old); });

    expect(screen.getByRole('heading', { name: saved.title })).not.toBeNull();
    expect(screen.getByText(saved.description)).not.toBeNull();
    expect(screen.getByText('Public visibility: Private')).not.toBeNull();
    expect(screen.getByText('Reason: public content changed')).not.toBeNull();
    expect(screen.queryByText('Public visibility: Public')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Make this request public' }));
    await waitFor(() => {
      expect(mocks.confirmDataRequestPublication).toHaveBeenCalledWith(
        old.id, 'b'.repeat(64), 'request-publication-v1'
      );
    });
  });

  for (const change of ['slug', 'auth'] as const) {
    for (const order of ['load first', 'mutation first'] as const) {
      it(`keeps the new ${change} context when an old Save finishes ${order}`, async () => {
        const old = makeOwnerRequest({ title: 'Old request', public_content_hash: 'a'.repeat(64) });
        const next = makeOwnerRequest({
          id: 'request-2',
          slug: change === 'slug' ? 'other-request' : old.slug,
          buyer_id: change === 'auth' ? 'buyer-2' : owner.id,
          title: 'New request',
          public_content_hash: 'c'.repeat(64),
        });
        const savedOld = { ...old, title: 'Stale saved request', public_content_hash: 'b'.repeat(64) };
        const patch = deferred<DataRequestDetail>();
        const nextGet = deferred<DataRequestDetail>();
        mocks.getDataRequest.mockResolvedValueOnce(old).mockReturnValueOnce(nextGet.promise);
        mocks.updateDataRequest.mockReturnValue(patch.promise);
        mocks.confirmDataRequestPublication.mockResolvedValue(next);
        const view = render(<DataRequestDetailClient slug={old.slug} initialRequest={old} />);
        await screen.findByRole('button', { name: 'Edit request' });
        fireEvent.click(screen.getByRole('button', { name: 'Edit request' }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: savedOld.title } });
        fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        expect(mocks.updateDataRequest).toHaveBeenCalledWith(old.id, expect.anything());

        if (change === 'auth') mocks.auth.user = { ...owner, id: 'buyer-2' };
        view.rerender(<DataRequestDetailClient slug={next.slug} initialRequest={next} />);
        expect(screen.queryByRole('heading', { name: old.title })).toBeNull();
        expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
        await waitFor(() => expect(mocks.getDataRequest).toHaveBeenCalledTimes(2));
        if (order === 'load first') {
          await act(async () => { nextGet.resolve(next); });
          await act(async () => { patch.resolve(savedOld); });
        } else {
          await act(async () => { patch.resolve(savedOld); });
          await act(async () => { nextGet.resolve(next); });
        }
        expect(screen.getByRole('heading', { name: next.title })).not.toBeNull();
        expect(screen.queryByRole('heading', { name: savedOld.title })).toBeNull();
        expect(mocks.toast).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Make this request public' }));
        await waitFor(() => expect(mocks.confirmDataRequestPublication).toHaveBeenCalledWith(
          next.id, 'c'.repeat(64), 'request-publication-v1'
        ));
      });
    }
  }

  for (const action of ['Open request', 'Make this request public', 'Make this request private', 'Delete', 'Renew request'] as const) {
    it(`ignores an old ${action} completion after navigating to another request`, async () => {
      const old = makeOwnerRequest({
        status: action === 'Open request' ? 'draft' : action === 'Renew request' ? 'expired' : 'open',
        public_consent_status: action === 'Make this request private' ? 'consented' : 'required',
        publication_decision: action === 'Make this request private' ? 'eligible' : 'action_required',
      });
      const next = makeOwnerRequest({ id: 'request-2', slug: 'next-request', title: 'Next request', public_content_hash: 'c'.repeat(64) });
      const mutation = deferred<DataRequestDetail>();
      const nextGet = deferred<DataRequestDetail>();
      mocks.getDataRequest.mockResolvedValueOnce(old).mockReturnValueOnce(nextGet.promise);
      if (action === 'Open request') mocks.publishDataRequest.mockReturnValue(mutation.promise);
      if (action === 'Make this request public') mocks.confirmDataRequestPublication.mockReturnValue(mutation.promise);
      if (action === 'Make this request private') mocks.withdrawDataRequestPublication.mockReturnValue(mutation.promise);
      if (action === 'Delete') mocks.deleteDataRequest.mockReturnValue(mutation.promise);
      if (action === 'Renew request') mocks.renewDataRequest.mockReturnValue(mutation.promise);
      const view = render(<DataRequestDetailClient slug={old.slug} initialRequest={old} />);
      fireEvent.click(screen.getByRole('button', { name: action }));
      view.rerender(<DataRequestDetailClient slug={next.slug} initialRequest={next} />);
      await waitFor(() => expect(mocks.getDataRequest).toHaveBeenCalledTimes(2));
      await act(async () => { nextGet.resolve(next); });
      await act(async () => { mutation.resolve(old); });
      expect(screen.getByRole('heading', { name: next.title })).not.toBeNull();
      expect(mocks.toast).not.toHaveBeenCalled();
      expect(mocks.routerPush).not.toHaveBeenCalled();
    });
  }

  it('does not show an old Save error after an auth change', async () => {
    const old = makeOwnerRequest();
    const next = makeOwnerRequest({ id: 'request-2', buyer_id: 'buyer-2', title: 'New owner request' });
    const patch = deferred<DataRequestDetail>();
    mocks.getDataRequest.mockResolvedValueOnce(old).mockResolvedValueOnce(next);
    mocks.updateDataRequest.mockReturnValue(patch.promise);
    const view = render(<DataRequestDetailClient slug={old.slug} initialRequest={old} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    mocks.auth.user = { ...owner, id: 'buyer-2' };
    view.rerender(<DataRequestDetailClient slug={old.slug} initialRequest={next} />);
    await screen.findByRole('heading', { name: next.title });
    await act(async () => { patch.reject(new Error('old failure')); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('keeps a successful Save when a same-context reload starts during PATCH and finishes later', async () => {
    const old = makeOwnerRequest({ title: 'Before save' });
    const saved = makeOwnerRequest({
      title: 'After save',
      public_content_hash: 'b'.repeat(64),
      publication_reason: 'public_content_changed',
    });
    const patch = deferred<DataRequestDetail>();
    const reload = deferred<DataRequestDetail>();
    mocks.getDataRequest.mockResolvedValueOnce(old).mockReturnValueOnce(reload.promise);
    mocks.updateDataRequest.mockReturnValue(patch.promise);
    const view = render(<DataRequestDetailClient slug={old.slug} initialRequest={old} />);
    await screen.findByRole('button', { name: 'Edit request' });
    fireEvent.click(screen.getByRole('button', { name: 'Edit request' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: saved.title } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    mocks.auth.user = { ...owner };
    view.rerender(<DataRequestDetailClient slug={old.slug} initialRequest={old} />);
    await waitFor(() => expect(mocks.getDataRequest).toHaveBeenCalledTimes(2));
    await act(async () => { patch.resolve(saved); });
    await act(async () => { reload.resolve(old); });
    expect(screen.getByRole('heading', { name: saved.title })).not.toBeNull();
    expect(screen.getByText('Reason: public content changed')).not.toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(
      'Request changes saved. Review the public visibility status before confirming.', 'success'
    );
  });



  const ownerActions = [
    ['save', mocks.updateDataRequest],
    ['open', mocks.publishDataRequest],
    ['delete', mocks.deleteDataRequest],
    ['confirm', mocks.confirmDataRequestPublication],
    ['withdraw', mocks.withdrawDataRequestPublication],
  ] as const;

  function lifetimeRequest(action: string) {
    return makeOwnerRequest({
      status: action === 'open' ? 'draft' : 'open',
      public_consent_status: action === 'withdraw' ? 'consented' : 'required',
    });
  }

  function startOwnerAction(action: string) {
    const labels: Record<string, string> = {
      open: 'Open request', delete: 'Delete', confirm: 'Make this request public',
      withdraw: 'Make this request private', save: 'Save changes',
    };
    if (action === 'save') fireEvent.click(screen.getByRole('button', { name: 'Edit request' }));
    fireEvent.click(screen.getByRole('button', { name: labels[action] }));
  }

  for (const [action, api] of ownerActions) {
    for (const outcome of ['success', 'error'] as const) {
      for (const timing of ['delayed', 'settled before departure commit'] as const) {
        it(`retires ${action} ${outcome} after unmount (${timing})`, async () => {
          const request = lifetimeRequest(action);
          const pending = deferred<DataRequestDetail>();
          mocks.getDataRequest.mockResolvedValue(request);
          api.mockReturnValue(pending.promise);
          const view = render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
          await act(async () => {});
          startOwnerAction(action);
          expect(api).toHaveBeenCalledTimes(1);
          const settle = () => outcome === 'success' ? pending.resolve(request) : pending.reject(new Error('Retired failure'));
          if (timing === 'delayed') view.unmount();
          await act(async () => {
            settle();
            // Commit synchronously before the queued await continuation runs.
            if (timing !== 'delayed') view.unmount();
          });
          expect(mocks.toast).not.toHaveBeenCalled();
          expect(mocks.routerPush).not.toHaveBeenCalled();
          expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(1);
        });
      }

      it(`completes ordinary ${action} ${outcome} under StrictMode`, async () => {
        const request = lifetimeRequest(action);
        const pending = deferred<DataRequestDetail>();
        mocks.getDataRequest.mockResolvedValue(request);
        api.mockReturnValue(pending.promise);
        render(<StrictMode><DataRequestDetailClient slug={request.slug} initialRequest={request} /></StrictMode>);
        await act(async () => {});
        startOwnerAction(action);
        await act(async () => {
          if (outcome === 'success') pending.resolve({ ...request, title: 'Saved current visit' });
          else pending.reject(new Error('Current failure'));
        });
        expect(api).toHaveBeenCalledTimes(1);
        if (action === 'save' && outcome === 'error') {
          expect(screen.getByRole('alert').textContent).toContain('Could not save request.');
          expect(screen.getByRole('textbox', { name: 'Title' })).toHaveProperty('value', request.title);
          expect(screen.getByRole('button', { name: 'Save changes' })).toHaveProperty('disabled', false);
        } else {
          expect(mocks.toast).toHaveBeenCalledTimes(1);
          expect(mocks.toast.mock.calls[0][1]).toBe(outcome);
        }
        expect(mocks.routerPush.mock.calls).toEqual(action === 'delete' && outcome === 'success' ? [['/dashboard/requests']] : []);
      });
    }
  }

  it.each(['success', 'error'])('retires a supplier quote %s on departure without a follow-on GET', async (outcome) => {
    const post = deferred<typeof savedQuote>();
    mocks.submitDataRequestResponse.mockReturnValue(post.promise);
    await renderSupplier();
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    cleanup();
    await act(async () => {
      if (outcome === 'success') post.resolve(keyedQuote());
      else post.reject(new Error('Lost result after departure'));
    });
    expect(mocks.getDataRequestResponses).toHaveBeenCalledTimes(1);
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each(['slug', 'user'] as const)('an obsolete finally cannot release a later mutation after %s changes', async (change) => {
    const old = makeOwnerRequest();
    const next = makeOwnerRequest({ id: 'request-2', slug: change === 'slug' ? 'next-request' : old.slug,
      buyer_id: change === 'user' ? 'buyer-2' : owner.id });
    const first = deferred<DataRequestDetail>();
    const second = deferred<DataRequestDetail>();
    mocks.getDataRequest.mockResolvedValueOnce(old).mockResolvedValue(next);
    mocks.confirmDataRequestPublication.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const view = render(<DataRequestDetailClient slug={old.slug} initialRequest={old} />);
    await act(async () => {});
    startOwnerAction('confirm');
    if (change === 'user') mocks.auth.user = { ...owner, id: 'buyer-2' };
    view.rerender(<DataRequestDetailClient slug={next.slug} initialRequest={next} />);
    await screen.findByRole('button', { name: 'Make this request public' });
    startOwnerAction('confirm');
    await act(async () => { first.reject(new Error('Retired failure')); });
    expect(screen.getByRole('button', { name: 'Updating...' })).toHaveProperty('disabled', true);
    expect(mocks.toast).not.toHaveBeenCalled();
    await act(async () => { second.resolve(next); });
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.confirmDataRequestPublication.mock.calls).toEqual([
      [old.id, old.public_content_hash, old.required_public_consent_policy_version],
      [next.id, next.public_content_hash, next.required_public_consent_policy_version],
    ]);
  });

  it.each(['success', 'error'])('preserves a pending Open %s through same-account token and user refresh', async (outcome) => {
    const request = makeDraft();
    const pending = deferred<DataRequestDetail>();
    mocks.getDataRequest.mockResolvedValue(request);
    mocks.publishDataRequest.mockReturnValue(pending.promise);
    const view = render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    await act(async () => {});
    startOwnerAction('open');
    mocks.auth.token = 'synthetic-refreshed-token';
    mocks.auth.user = { ...owner, first_name: 'Refreshed name' };
    view.rerender(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    await act(async () => {
      if (outcome === 'success') pending.resolve({ ...request, status: 'open' });
      else pending.reject(new Error('Current failure'));
    });
    expect(mocks.publishDataRequest.mock.calls).toEqual([[request.id]]);
    expect(mocks.toast).toHaveBeenCalledTimes(1);
    expect(mocks.toast.mock.calls[0][1]).toBe(outcome);
  });

  it.each(['initial', 'retry'])('retires a pending %s read before a later visit to the same route', async (phase) => {
    const pending = deferred<DataRequestDetail>();
    if (phase === 'retry') mocks.getDataRequest.mockRejectedValueOnce(new Error('Offline'));
    mocks.getDataRequest.mockReturnValueOnce(pending.promise);
    const request = makeOwnerRequest({ title: 'New visit' });
    const view = render(<DataRequestDetailClient slug={request.slug} initialRequest={null} />);
    if (phase === 'retry') fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    view.unmount();
    mocks.getDataRequest.mockResolvedValue(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={null} />);
    await screen.findByRole('heading', { name: request.title });
    await act(async () => { pending.resolve(makeDraft()); });
    expect(screen.getByRole('heading', { name: request.title })).not.toBeNull();
    expect(mocks.getDataRequestResponses.mock.calls).toEqual([[request.id]]);
  });

  it('does not let a retired StrictMode read overwrite the live setup read', async () => {
    const retired = deferred<DataRequestDetail>();
    const live = makeOwnerRequest({ title: 'Live setup' });
    mocks.getDataRequest.mockReturnValueOnce(retired.promise).mockResolvedValueOnce(live);
    render(<StrictMode><DataRequestDetailClient slug={live.slug} initialRequest={null} /></StrictMode>);
    await screen.findByRole('heading', { name: live.title });
    await act(async () => { retired.resolve(makeDraft()); });
    expect(screen.getByRole('heading', { name: live.title })).not.toBeNull();
    expect(mocks.getDataRequestResponses.mock.calls).toEqual([[live.id]]);
  });

  it('retires a quote reconciliation read when the supplier context changes', async () => {
    const saved = deferred<typeof savedQuote[]>();
    mocks.submitDataRequestResponse.mockRejectedValue(new Error('Lost result'));
    await renderSupplier();
    mocks.getDataRequestResponses.mockReturnValueOnce(saved.promise).mockResolvedValue([]);
    fillQuote();
    fireEvent.click(screen.getByRole('button', { name: 'Submit Response' }));
    await screen.findByRole('alert');
    mocks.auth.user = { ...owner, id: 'supplier-2', role: 'seller' };
    // A fresh root also covers departure followed by the same route being visited again.
    cleanup();
    const request = makeOwnerRequest();
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    await act(async () => {});
    await act(async () => { saved.resolve([keyedQuote()]); });
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Proposal' })).toHaveProperty('value', '');
    expect(mocks.submitDataRequestResponse).toHaveBeenCalledTimes(1);
  });

  it('hides Open and Delete while a draft edit is open', async () => {
    const draft = makeDraft();
    mocks.getDataRequest.mockResolvedValue(draft);
    render(<DataRequestDetailClient slug={draft.slug} initialRequest={draft} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit request' }));
    expect(screen.queryByRole('button', { name: 'Open request' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    await waitFor(() => expect(mocks.getDataRequestResponses).toHaveBeenCalledWith(draft.id));
  });

  it('cancels an owner edit without sending a mutation', async () => {
    const request = makeDraft();
    mocks.getDataRequest.mockResolvedValue(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit request' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), {
      target: { value: 'A changed description that has not been saved.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mocks.updateDataRequest).not.toHaveBeenCalled();
    expect(screen.getByText(request.description)).not.toBeNull();
  });

  it('keeps edited inputs and private status when save fails', async () => {
    const request = makeOwnerRequest({ publication_reason: 'contact_or_personal_data_detected' });
    mocks.getDataRequest.mockResolvedValue(request);
    mocks.updateDataRequest.mockRejectedValue(new Error('network unavailable'));
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit request' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Description' }), {
      target: { value: 'A corrected description with no contact details.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Could not save request. Please try again.');
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveProperty('value', 'A corrected description with no contact details.');
    expect(screen.getByText('Public visibility: Private')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Make this request public' })).toBeNull();
    expect(mocks.confirmDataRequestPublication).not.toHaveBeenCalled();
  });

  it('does not offer edit controls to a nonowner or for a noneditable status', async () => {
    const request = makeOwnerRequest();
    mocks.auth.user = { ...owner, id: 'other-buyer' };
    mocks.getDataRequest.mockResolvedValue(request);
    const view = render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    expect(screen.queryByRole('button', { name: 'Edit request' })).toBeNull();
    await act(async () => { await mocks.getDataRequest.mock.results[0].value; });
    expect(mocks.getDataRequestResponses).toHaveBeenCalledWith(request.id);
    view.unmount();

    mocks.auth.user = owner;
    const closed = makeOwnerRequest({ status: 'responses_received' });
    mocks.getDataRequest.mockResolvedValue(closed);
    render(<DataRequestDetailClient slug={closed.slug} initialRequest={closed} />);
    expect(screen.queryByRole('button', { name: 'Edit request' })).toBeNull();
    await act(async () => { await mocks.getDataRequest.mock.results[1].value; });
    await act(async () => { await mocks.getDataRequestResponses.mock.results[0].value; });
    expect(mocks.getDataRequestResponses).toHaveBeenCalledWith(closed.id);
    expect(mocks.updateDataRequest).not.toHaveBeenCalled();
  });

  it('does not claim the request is public when a later automatic check is still pending', async () => {
    const request = makeOwnerRequest();
    const updated = makeOwnerRequest({
      public_consent_status: 'consented',
      publication_decision: 'needs_review',
      publication_reason: 'automated_check_unavailable',
      publication_decision_version: 2,
      publication_next_action: 'No action is needed; the safety check will retry automatically.',
    });
    mocks.getDataRequest.mockResolvedValue(request);
    mocks.confirmDataRequestPublication.mockResolvedValue(updated);

    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Make this request public' }));

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(
        'Your publication choice was saved. The status below explains what happens next.',
        'success'
      );
    });
    expect(await screen.findByText('Automatic check pending')).not.toBeNull();
    expect(screen.queryByText('Public visibility: Public')).toBeNull();
  });

  it('offers the owner a new request link instead of renewal guidance on a closed request', async () => {
    const nextAction = 'Open or renew the request when allowed.';
    const request = makeOwnerRequest({
      status: 'closed',
      publication_decision: 'ineligible',
      publication_reason: 'request_not_open',
      publication_next_action: nextAction,
    });
    mocks.getDataRequest.mockResolvedValue(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    expect(await screen.findByText('Reason: request not open')).not.toBeNull();
    expect(screen.queryByText(nextAction)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Renew request' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Post a new request' }).getAttribute('href')).toBe('/requests/new');
  });

  it('blocks publication withdrawal until a pending renewal finishes', async () => {
    const request = makeOwnerRequest({
      status: 'expired',
      public_consent_status: 'consented',
      publication_decision: 'ineligible',
      publication_reason: 'request_not_open',
      publication_next_action: 'Open or renew the request when allowed.',
    });
    const renewed = makeOwnerRequest({
      public_consent_status: 'consented',
      publication_decision: 'eligible',
      publication_reason: 'eligible',
    });
    const renewal = deferred<DataRequestDetail>();
    mocks.getDataRequest.mockResolvedValue(request);
    mocks.renewDataRequest.mockReturnValue(renewal.promise);
    mocks.withdrawDataRequestPublication.mockResolvedValue({
      ...renewed,
      public_consent_status: 'withdrawn',
      publication_decision: 'ineligible',
      publication_reason: 'consent_withdrawn',
    });
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    expect(await screen.findByText('Open or renew the request when allowed.')).not.toBeNull();
    const withdraw = screen.getByRole('button', { name: 'Make this request private' });
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Renew request' }));
      expect(withdraw).toHaveProperty('disabled', false);
      fireEvent.click(withdraw);
    });
    expect(mocks.renewDataRequest).toHaveBeenCalledExactlyOnceWith(request.id);
    expect(withdraw).toHaveProperty('disabled', true);
    expect(mocks.withdrawDataRequestPublication).not.toHaveBeenCalled();

    await act(async () => { renewal.resolve(renewed); });
    expect(withdraw).toHaveProperty('disabled', false);
    fireEvent.click(withdraw);
    expect(await screen.findByText('Reason: consent withdrawn')).not.toBeNull();
    expect(mocks.withdrawDataRequestPublication).toHaveBeenCalledExactlyOnceWith(request.id);
  });

  it('withdraws public consent without deleting the request', async () => {
    const request = makeOwnerRequest({
      public_consent_status: 'consented',
      publication_decision: 'eligible',
      publication_reason: 'eligible',
      publication_next_action: 'Published automatically.',
    });
    const updated = makeOwnerRequest({
      status: 'responses_received',
      public_consent_status: 'withdrawn',
      publication_decision: 'ineligible',
      publication_reason: 'consent_withdrawn',
      publication_decision_version: 2,
      publication_next_action: 'Consent again if you want to republish this request.',
    });
    const republished = makeOwnerRequest({
      status: 'responses_received',
      public_consent_status: 'consented',
      publication_decision: 'eligible',
      publication_reason: 'eligible',
      publication_decision_version: 3,
      publication_next_action: 'Published automatically.',
    });
    mocks.getDataRequest.mockResolvedValue(request);
    mocks.withdrawDataRequestPublication.mockResolvedValue(updated);
    mocks.confirmDataRequestPublication.mockResolvedValue(republished);

    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Make this request private' }));

    await waitFor(() => {
      expect(mocks.withdrawDataRequestPublication).toHaveBeenCalledWith(request.id);
    });
    expect(mocks.deleteDataRequest).not.toHaveBeenCalled();
    expect(await screen.findByText('Consent again if you want to republish this request.')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Make this request public' }));
    await waitFor(() => {
      expect(mocks.confirmDataRequestPublication).toHaveBeenCalledWith(
        request.id,
        'a'.repeat(64),
        'request-publication-v1'
      );
    });
  });

  it('does not ask the buyer to act while an automatic safety retry is pending', async () => {
    const request = makeOwnerRequest({
      publication_decision: 'needs_review',
      publication_reason: 'automated_check_unavailable',
      publication_next_action: 'No action is needed; the safety check will retry automatically.',
    });
    mocks.getDataRequest.mockResolvedValue(request);

    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    expect(await screen.findByText('Automatic check pending')).not.toBeNull();
    expect(screen.getByText('No action is needed; the safety check will retry automatically.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Make this request public' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make this request private' })).toBeNull();
  });

  it('does not describe a genuine safety exception as an automatic retry', async () => {
    const request = makeOwnerRequest({
      publication_decision: 'needs_review',
      publication_reason: 'safety_uncertain',
      publication_check_outcome: 'uncertain',
      publication_next_action: 'The safety check needs a bounded exception review.',
    });
    mocks.getDataRequest.mockResolvedValue(request);

    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    expect(await screen.findByText('The safety check needs a bounded exception review.')).not.toBeNull();
    expect(screen.getByText(/could not make a clear safety decision/)).not.toBeNull();
    expect(screen.queryByText('Automatic check pending')).toBeNull();
  });

  it('shows an unavailable check and a bounded recovery schedule to the owner', async () => {
    const request = makeOwnerRequest({
      publication_decision: 'needs_review',
      publication_reason: 'automated_check_unavailable',
      publication_check_outcome: 'unavailable',
      publication_checked_at: '2026-09-28T02:08:00Z',
      publication_retry_count: 6,
      publication_retry_stage: 'recovery_probe',
      publication_retry_at: '2026-09-28T03:08:00Z',
    });
    mocks.getDataRequest.mockResolvedValue(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    expect(await screen.findByText(/The automated check was unavailable/)).not.toBeNull();
    expect(screen.getByText(/A recovery check is scheduled/)).not.toBeNull();
    expect(screen.getByText(/This schedule does not confirm a check ran/)).not.toBeNull();
    const checkTimes = Array.from(document.querySelectorAll('time'));
    expect(checkTimes.map((time) => time.getAttribute('datetime'))).toEqual([
      '2026-09-28T02:08:00.000Z',
      '2026-09-28T03:08:00.000Z',
    ]);
    for (const time of checkTimes) {
      expect(time.textContent?.trim()).toMatch(/^[A-Z][a-z]{2} \d{1,2}, 2026, \d{1,2}:\d{2} (?:AM|PM) \S+$/);
    }
    expect(screen.queryByText(/safe to publish/i)).toBeNull();
    expect(screen.getByText('Public visibility: Private')).not.toBeNull();
  });

  it.each([
    [{ publication_check_outcome: null, publication_checked_at: null, publication_retry_at: null, publication_retry_stage: 'none' }, 'Not checked yet.', 'No next check is scheduled.'],
    [{ publication_check_outcome: 'bogus', publication_checked_at: '2026-02-30T10:00:00Z', publication_retry_at: 'bad date', publication_retry_stage: 'fast_retry', publication_retry_count: 2 }, 'Unknown.', 'Next check time unknown.'],
    [{ publication_check_outcome: 'unavailable', publication_checked_at: '2026-09-28T02:08:00Z', publication_retry_at: '2026-09-28T03:08:00Z', publication_retry_stage: 'fast_retry', publication_retry_count: 5 }, 'A fast retry is scheduled.', 'A fast retry is scheduled.'],
    [{ publication_check_outcome: 'unavailable', publication_checked_at: null, publication_retry_at: '2026-09-28T03:08:00Z', publication_retry_stage: 'fast_retry', publication_retry_count: 6 }, 'Retry stage unknown.', 'Retry stage unknown.'],
  ] as const)('handles absent or malformed check state without inventing a completed check %#', async (fields, expected, retry) => {
    const request = makeOwnerRequest(fields as Partial<ExistingRequest>);
    mocks.getDataRequest.mockResolvedValue(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);
    expect(await screen.findAllByText((content) => content.includes(expected))).not.toHaveLength(0);
    expect(screen.getByText((content) => content.includes(retry))).not.toBeNull();
    expect(screen.queryByText('Invalid Date')).toBeNull();
  });

  it.each(['anonymous', 'another buyer'])('keeps check and retry details out of the %s view', async (viewer) => {
    const request = makeOwnerRequest({
      publication_check_outcome: 'unavailable',
      publication_checked_at: '2026-09-28T02:08:00Z',
      publication_retry_count: 6,
      publication_retry_stage: 'recovery_probe',
      publication_retry_at: '2026-09-28T03:08:00Z',
    });
    mocks.auth.user = viewer === 'anonymous' ? null : { ...owner, id: 'other-buyer' };
    mocks.auth.isAuthenticated = viewer !== 'anonymous';
    mocks.getDataRequest.mockResolvedValue(request);
    render(<DataRequestDetailClient slug={request.slug} initialRequest={request} />);

    await waitFor(() => expect(mocks.getDataRequest).toHaveBeenCalled());
    expect(screen.queryByText(/Last check outcome:/)).toBeNull();
    expect(screen.queryByText(/Next check:/)).toBeNull();
    expect(screen.queryByText(/A recovery check is scheduled/)).toBeNull();
  });
});
