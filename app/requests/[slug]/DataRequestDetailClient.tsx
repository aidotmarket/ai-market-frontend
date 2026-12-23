'use client';

import { useContext, useEffect, useLayoutEffect, useState, useCallback, useRef, useSyncExternalStore } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useAuthStore } from '@/store/auth';
import { useToast } from '@/components/Toast';
import {
  getDataRequest,
  updateDataRequest,
  publishDataRequest,
  renewDataRequest,
  deleteDataRequest,
  submitDataRequestResponse,
  getDataRequestResponses,
  updateDataRequestResponse,
  type UpdateDataRequestResponsePayload,
  confirmDataRequestPublication,
  withdrawDataRequestPublication,
} from '@/api/data-requests';
import { authSessionOwner, isAuthSessionOwner, subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { buyerRequestAnonymizationEnabled, exactPublicationPreview, hasPrivatePublication, isRequestId, ownerRequestHref } from '@/lib/buyer-request-publication';
import { emptyRespondDraft, sameRespondDraft as sameResponseDraft, type Action, type RespondDraft, type RespondSubmission } from '@/lib/continuity/state';
import { isCurrentRespondSetup, openRespondCheckpoint, prepareRespondSetup, RespondContinuity, type RespondAdmission, type RespondCheckpoint } from '@/lib/continuity/respond';
import { useRespondReadiness } from '@/lib/continuity/respond-readiness';
import RequestConversation, { PRIVATE_CONVERSATION_HEADING_ID } from '@/components/RequestConversation';
import { formatDate } from '@/lib/format';
import { parseRequestCategories, REQUEST_CATEGORY_HINT } from '@/lib/marketplaceCategories';
import { canonicalRequestResponsePath } from '@/lib/redirect';
import { requestDisplayTitle } from '@/lib/request-display-title';
import { requestUrgencyLabel } from '@/lib/request-urgency';
import { responseStatusLabel } from '@/lib/request-response-status';
import { AxiosError } from 'axios';
import type { DataRequestDetail, DataRequestResponse, DataRequestUrgency, User } from '@/types';

const URGENCY_BADGE: Record<DataRequestUrgency, string> = {
  low: 'bg-gray-100 text-gray-700',
  normal: 'bg-[#E8EAF6] text-[#3F51B5]',
  high: 'bg-amber-100 text-amber-800',
  urgent: 'bg-red-100 text-red-800',
};

const STATUS_BADGE: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  open: 'bg-green-100 text-green-800',
  responses_received: 'bg-[#E8EAF6] text-[#303F9F]',
  fulfilled: 'bg-purple-100 text-purple-800',
  closed: 'bg-gray-100 text-gray-600',
  expired: 'bg-red-100 text-red-700',
};

const CHECK_OUTCOME_TEXT: Record<string, string> = {
  clean: 'The last automated check found no contact or personal data.',
  contact_or_personal_data: 'The last automated check found contact or personal data. Review the request text before publishing.',
  rejected: 'The last automated check rejected this request for publication.',
  uncertain: 'The last automated check could not make a clear safety decision.',
  unavailable: 'The automated check was unavailable. This request is not public while the check remains unresolved.',
};

function checkedTime(value: unknown): { iso: string; label: string } | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, zone] = match;
  const y = Number(year), m = Number(month), d = Number(day);
  const calendar = new Date(Date.UTC(y, m - 1, d));
  if (calendar.getUTCFullYear() !== y || calendar.getUTCMonth() + 1 !== m || calendar.getUTCDate() !== d) return null;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return null;
  if (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return {
    iso: date.toISOString(),
    label: new Intl.DateTimeFormat('en-US', {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(date),
  };
}

function retryDescription(request: DataRequestDetail): string {
  const { publication_retry_stage: stage, publication_retry_count: count } = request;
  if (request.publication_retry_at == null && (stage == null || stage === 'none')) return 'No next check is scheduled.';
  const next = checkedTime(request.publication_retry_at);
  if (!next) return 'Next check time unknown.';
  if (stage === 'fast_retry' && typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= 5) return 'A fast retry is scheduled.';
  if (stage === 'recovery_probe' && count === 6) return 'A recovery check is scheduled.';
  return 'Retry stage unknown.';
}

function quoteErrorMessage(status: number | undefined, detail: unknown, key: string, refused: boolean): string {
  if (status === 401) return 'Your session needs to be verified. Your entered quote is preserved. Try submitting again once saved quotes load.';
  if (status === 403 && detail && typeof detail === 'object' && 'error' in detail && detail.error === 'capability_required') {
    const steps = 'missing_steps' in detail && Array.isArray(detail.missing_steps) ? detail.missing_steps : [];
    const labels: Record<string, string> = { profile_name: 'profile name', company_name: 'company name', totp_enabled: 'two-factor authentication' };
    const basic = steps.filter((step): step is string => typeof step === 'string' && step in labels).map((step) => labels[step]);
    return `Quote not recorded. ${basic.length ? `Complete basic seller setup (${basic.join(', ')}) in your account, then try again.` : 'The service blocked seller access. Check your seller account setup or contact support.'}${steps.includes('stripe_payouts_live') ? ' The service also reported a Stripe requirement. Nonbinding quotes do not require Stripe; contact support if this block remains. Stripe is required for paid transactions.' : ''}`;
  }
  if (refused) {
    const reason = typeof detail === 'string' ? detail : Array.isArray(detail)
      ? detail.map((item) => item && typeof item.msg === 'string' ? item.msg : '').filter(Boolean).join('; ')
      : detail && typeof detail === 'object' && 'message' in detail && typeof detail.message === 'string' ? detail.message : '';
    const safeReason = reason.replaceAll(new RegExp(key, 'gi'), '[submission ID]');
    const guidance = status === 403 ? 'Check your seller account setup or contact support before trying again.'
      : status === 400 || status === 422 ? 'Review the quote fields and try again.'
      : safeReason ? '' : 'Try again later.';
    return ['Quote not recorded.', safeReason, guidance].filter(Boolean).join(' ');
  }
  if (status === 409) return 'The service reports a quote conflict. Check saved quotes to confirm this submission.';
  return 'Could not confirm whether your quote was recorded. Check saved quotes or retry the original submission. Your entered quote is preserved.';
}

const EMPTY_RESPONSE_DRAFT = Object.freeze(emptyRespondDraft(true));
const QUOTE_NOT_CONFIRMED = 'The original submission remains unconfirmed. Check saved quotes or retry using the original values. Edits are kept as an unsent draft.';
const QUOTE_CONFLICT = 'The service could not match this submission to a saved quote. Your entered quote is preserved.';
const CHECKPOINT_UNAVAILABLE = 'Draft recovery is unavailable for this visit.';
const CHECKPOINT_WRITE_FAILED = 'The draft checkpoint could not be updated. Your last saved draft is preserved.';
const PROPOSAL_LENGTH_GUIDANCE = 'Enter 20 to 5,000 characters for the proposal, excluding leading and trailing whitespace.';
const TIMELINE_LENGTH_GUIDANCE = 'Enter up to 100 characters for the timeline, excluding leading and trailing whitespace, or leave it blank.';
const PRICE_PATTERN = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/;
const PRICE_GUIDANCE = 'Enter a USD amount from 0 to 9,999,999,999.99 with up to two decimal places, or leave the price blank.';

type ResponseAction = 'under_review' | 'accepted' | 'rejected' | 'withdrawn';
type ConfirmableAction = Exclude<ResponseAction, 'under_review'>;
const OPEN_RESPONSE_STATUSES = new Set(['submitted', 'under_review']);
const RESPONSE_ACTION_DONE: Record<ResponseAction, string> = {
  under_review: 'Quote marked under review.',
  accepted: 'Quote accepted.',
  rejected: 'Quote rejected.',
  withdrawn: 'Quote withdrawn.',
};
// Accept matches the request and rejects the other open quotes. It creates no order, payment or delivery.
const CONFIRMATION_COPY: Record<ConfirmableAction, { title: string; body: string; confirm: string }> = {
  accepted: {
    title: 'Accept this quote?',
    body: 'This is final. Your request will be marked as matched and will stop taking new quotes. All other open quotes on it will be rejected. Accepting does not charge you and does not deliver any data.',
    confirm: 'Yes, accept quote',
  },
  rejected: {
    title: 'Reject this quote?',
    body: 'This is final. You cannot accept this quote later.',
    confirm: 'Yes, reject quote',
  },
  withdrawn: {
    title: 'Withdraw this quote?',
    body: 'This is final. The buyer can no longer accept it, and you cannot edit it again.',
    confirm: 'Yes, withdraw quote',
  },
};
const SELLER_STATUS_NOTES: Record<string, string> = {
  under_review: 'The buyer is reviewing this quote. It can no longer be edited or withdrawn.',
  accepted: 'The buyer accepted this quote.',
  rejected: 'This quote was not accepted.',
  withdrawn: 'You withdrew this quote.',
};
const QUOTE_CHANGED = 'This quote changed since the page loaded. The latest status is shown.';
const QUOTE_CHANGE_UNCONFIRMED = 'We could not confirm the change. The latest status is shown.';
const QUOTE_CHANGE_REFUSED = 'That change was not possible. Try again or contact support.';

// The service accepts a quote only while the request can become matched, which is from responses_received.
function acceptUnavailableNote(requestStatus: string) {
  if (requestStatus === 'expired') return 'To accept this quote, renew the request first.';
  if (requestStatus === 'closed' || requestStatus === 'matched' || requestStatus === 'fulfilled') {
    return 'Quotes on this request can no longer be accepted.';
  }
  return 'This quote cannot be accepted right now.';
}

// Maps a PATCH /responses failure to plain text. `block` hides seller controls the service refuses.
function responseActionFailure(err: unknown): { message: string; reload: boolean; block: boolean } {
  const status = err instanceof AxiosError ? err.response?.status : undefined;
  const detail: unknown = err instanceof AxiosError ? err.response?.data?.detail : undefined;
  if (status === 403 && detail && typeof detail === 'object' && 'error' in detail && detail.error === 'capability_required') {
    const steps = ('missing_steps' in detail && Array.isArray(detail.missing_steps) ? detail.missing_steps : [])
      .filter((step): step is string => typeof step === 'string');
    const labels: Record<string, string> = { profile_name: 'profile name', company_name: 'company name', totp_enabled: 'two-factor authentication' };
    const basic = steps.filter(step => step in labels).map(step => labels[step]);
    const suspended = 'effective_status' in detail && detail.effective_status === 'suspended';
    const message = suspended ? 'Quote not changed. Seller access is suspended.'
      : basic.length ? `Quote not changed. Complete basic seller setup (${basic.join(', ')}) in your account, then try again.`
      : steps.includes('stripe_payouts_live') ? 'Quote not changed. To edit or withdraw a quote, first finish Stripe payouts setup in your dashboard.'
      : 'Quote not changed. Check your seller account setup or contact support.';
    return { message, reload: false, block: true };
  }
  const code = detail && typeof detail === 'object' && 'code' in detail ? detail.code : undefined;
  if ((status === 429 && code === 'llm_budget_exhausted') || (status === 503 && code === 'request_mediation_unavailable')) {
    return { message: 'Quote not changed. Try again later.', reload: false, block: false };
  }
  if (status === 400 && typeof code === 'string') {
    const guidance = detail && typeof detail === 'object' && 'message' in detail && typeof detail.message === 'string' ? detail.message : '';
    return { message: `Quote not changed. ${guidance || 'Review the quote and try again.'}`, reload: false, block: false };
  }
  if (status === 422) return { message: 'Quote not changed. Review the quote fields and try again.', reload: false, block: false };
  if (status === 401) return { message: 'Your session needs to be verified. Sign in again, then try again.', reload: false, block: false };
  if (status === 400 || status === 403 || status === 404 || status === 409) return { message: QUOTE_CHANGED, reload: true, block: false };
  return { message: QUOTE_CHANGE_UNCONFIRMED, reload: true, block: false };
}

type ResponseAttempt = RespondSubmission & {
  readonly requestId: string;
  conflictingResponseId?: string;
};

type ResponseRead = {
  context: string;
  user: User;
  requestId: string;
  status: 'loading' | 'ready' | 'failed';
};

function matchesResponseScope(row: DataRequestResponse, requestId: string, userId?: string) {
  return row?.request_id === requestId && (userId === undefined || row.responder_id === undefined || row.responder_id === userId);
}

function visibleResponse(row: DataRequestResponse) {
  const visible = { ...row };
  delete visible.client_response_id;
  return visible;
}

function exactResponse(rows: DataRequestResponse[], key: string, requestId: string, userId: string) {
  const keyed = rows.filter(row => row?.client_response_id === key);
  if (keyed.length !== 1) return null;
  const [row] = keyed;
  // The protected supplier list is seller-filtered. Its response schema omits responder_id.
  if (!matchesResponseScope(row, requestId, userId) || typeof row.id !== 'string' || !isRequestId(row.id)
    || rows.filter(item => item?.id === row.id).length !== 1 || typeof row.proposal !== 'string'
    || !['submitted', 'under_review', 'accepted', 'rejected', 'withdrawn'].includes(row.status)) return null;
  return visibleResponse(row);
}

function quoteState(row: DataRequestResponse | undefined) {
  if (!row) return undefined;
  return JSON.stringify([row.status, row.proposal, row.proposed_price ?? null, row.proposed_timeline ?? row.timeline ?? null, row.updated_at ?? null]);
}

function mergeSupplierResponses(existing: DataRequestResponse[], incoming: DataRequestResponse[]) {
  return [...incoming, ...existing.filter(row => !incoming.some(saved => saved.id === row.id))];
}

interface DataRequestDetailClientProps {
  slug: string;
  initialRequest: DataRequestDetail | null;
  boardQuery?: string;
}

function conversationHref(search: string, responseId: string) {
  const query = new URLSearchParams(search);
  query.set('response_id', responseId);
  return `?${query}#${PRIVATE_CONVERSATION_HEADING_ID}`;
}

function focusConversationHeading(heading: HTMLElement) {
  heading.focus({ preventScroll: true });
  heading.scrollIntoView?.();
}

export default function DataRequestDetailClient({
  slug,
  initialRequest,
  boardQuery,
}: DataRequestDetailClientProps) {
  const boardHref = boardQuery ? `/requests?${boardQuery}` : '/requests';
  const { user, isAuthenticated, hydrated } = useAuthStore();
  const router = useRouter();
  const searchParams = useSearchParams();
  const search = searchParams?.toString() ?? '';
  const [responseId, duplicateResponseId] = searchParams?.getAll('response_id') ?? [];
  const responseReturnPath = canonicalRequestResponsePath(slug, duplicateResponseId === undefined ? responseId : undefined);
  const hasPublicInitialRequest = initialRequest && !hasPrivatePublication(initialRequest);
  const renderPublicResponseLink = buyerRequestAnonymizationEnabled() && hasPublicInitialRequest;
  const waitForResponseAuth = responseReturnPath !== null && !renderPublicResponseLink && (!hydrated || !isAuthenticated);
  const responseSignInHref = responseReturnPath && `/login?redirect=${encodeURIComponent(responseReturnPath)}`;
  const { toast } = useToast();

  const owner = useSyncExternalStore(subscribeAuthSessionOwner, authSessionOwner, authSessionOwner);
  const userId = user?.id;
  const context = `${slug}\0${isAuthenticated}\0${userId ?? ''}\0${owner}`;
  const [requestRecord, setRequestRecord] = useState<{
    context: string;
    value: DataRequestDetail | null;
    resourceId?: string;
    verified: boolean;
    heldFor?: RespondAdmission;
  }>({ context, value: initialRequest, resourceId: initialRequest?.id, verified: false });
  const currentRecord = requestRecord.context === context ? requestRecord.value : null;
  const request = currentRecord && hasPrivatePublication(currentRecord) && (!isAuthenticated || userId !== currentRecord.buyer_id)
    ? null : currentRecord;
  const responseCount = request?.response_count;
  const hasResponseCount = typeof responseCount === 'number' && Number.isFinite(responseCount) && responseCount >= 0;
  const setRequest = (value: DataRequestDetail | null, preserveResource = false) => setRequestRecord(previous => ({
    context, value, resourceId: preserveResource && previous.context === context ? previous.resourceId : value?.id, verified: Boolean(value),
  }));
  const [conversationNavigation, setConversationNavigation] = useState(0);
  // A denied selector hides the heading until the next selection settles.
  const pendingConversationFocus = useRef<{ responseId: string; url: string } | null>(null);
  const requestId = request?.id;

  useLayoutEffect(() => {
    const clearFocus = () => { pendingConversationFocus.current = null; };
    window.addEventListener('popstate', clearFocus);
    window.addEventListener('hashchange', clearFocus);
    return () => {
      clearFocus();
      window.removeEventListener('popstate', clearFocus);
      window.removeEventListener('hashchange', clearFocus);
    };
  }, [context, requestId]);

  useLayoutEffect(() => {
    if (pendingConversationFocus.current?.url !== window.location.href) pendingConversationFocus.current = null;
  }, [search]);

  const onConversationSelectionSettled = useCallback((responseId: string, heading: HTMLHeadingElement | null) => {
    const intent = pendingConversationFocus.current;
    pendingConversationFocus.current = null;
    if (intent && heading && intent.responseId === responseId && intent.url === window.location.href && isAuthSessionOwner(owner)) {
      focusConversationHeading(heading);
    }
  }, [owner]);

  function activateConversation(event: React.MouseEvent<HTMLAnchorElement>, responseId: string) {
    if (event.defaultPrevented) return;
    const href = conversationHref(window.location.search, responseId);
    pendingConversationFocus.current = null;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      // History can change before the router updates the rendered href.
      event.currentTarget.href = href;
      return;
    }
    event.preventDefault();
    const url = new URL(href, window.location.href).href;
    const heading = document.getElementById(PRIVATE_CONVERSATION_HEADING_ID);
    if (!heading) pendingConversationFocus.current = { responseId, url };
    if (window.location.href !== url) window.history.pushState(null, '', url);
    setConversationNavigation(x => x + 1);
    if (heading) focusConversationHeading(heading);
  }
  const [quoteRevision, setQuoteRevision] = useState(0);
  const [responseRecord, setResponseRecord] = useState<{ context: string; requestId: string; buyer: boolean; items: DataRequestResponse[] } | null>(null);
  const [responseRead, setResponseRead] = useState<ResponseRead | null>(null);
  const [responseReload, setResponseReload] = useState(0);
  const [buyerResponsesLoaded, setBuyerResponsesLoaded] = useState(false);
  const isOwner = Boolean(isAuthenticated && userId && request && userId === request.buyer_id);
  const loadedResponses = responseRecord?.context === context && responseRecord.requestId === requestId && responseRecord.buyer === isOwner
    ? responseRecord.items : null;
  const responses = loadedResponses ?? [];
  const [loading, setLoading] = useState(initialRequest === null);
  const [readError, setReadError] = useState<'unavailable' | 'gone' | null>(null);
  const retryPending = useRef(false);
  const [publishing, setPublishing] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [updatingPublication, setUpdatingPublication] = useState(false);
  const [previewInvalidated, setPreviewInvalidated] = useState(false);
  const [preparationError, setPreparationError] = useState('');
  const [editing, setEditing] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editCategories, setEditCategories] = useState('');
  const [editFormats, setEditFormats] = useState('');
  const [editRegulatory, setEditRegulatory] = useState('');
  const [editProvenance, setEditProvenance] = useState('');
  const [responseActionId, setResponseActionId] = useState<string | null>(null);
  const [responseActionError, setResponseActionError] = useState('');
  const [editingResponseId, setEditingResponseId] = useState<string | null>(null);
  const [editResponseProposal, setEditResponseProposal] = useState('');
  const [editResponsePrice, setEditResponsePrice] = useState('');
  const [editResponseTimeline, setEditResponseTimeline] = useState('');
  const [confirmingAction, setConfirmingAction] = useState<{ id: string; status: ConfirmableAction } | null>(null);
  const [blockedResponses, setBlockedResponses] = useState<Record<string, string>>({});
  // A refused change says "changed" only when the reload shows a different quote or request.
  const [staleCheck, setStaleCheck] = useState<{ responseId: string; quote?: string; request: string; generation: number } | null>(null);
  const [settledLoad, setSettledLoad] = useState(0);
  const loadGeneration = useRef(0);
  const contextEpoch = useRef(0);
  const visitActive = useRef(false);
  const currentContext = useRef(context);
  const mutationPending = useRef(false);

  // Retire in the departure commit, before any queued promise continuation.
  // Each setup has a new epoch so StrictMode cannot revive retired work.
  useLayoutEffect(() => {
    visitActive.current = true;
    return () => {
      visitActive.current = false;
      contextEpoch.current++;
      loadGeneration.current++;
    };
  }, []);

  useLayoutEffect(() => {
    if (currentContext.current === context) return;
    currentContext.current = context;
    contextEpoch.current++;
    loadGeneration.current++;
    mutationPending.current = false;
    setRequest(null);
    setResponseRecord(null);
    setResponseRead(null);
    setBuyerResponsesLoaded(false);
    setLoading(true);
    setReadError(null);
    retryPending.current = false;
    setPublishing(false);
    setRenewing(false);
    setDeleting(false);
    setUpdatingPublication(false);
    setPreviewInvalidated(false);
    setPreparationError('');
    setEditing(false);
    setSavingEdit(false);
    setEditError('');
    setEditTitle('');
    setEditDescription('');
    setEditCategories('');
    setEditFormats('');
    setEditRegulatory('');
    setEditProvenance('');
    setResponseActionId(null);
    setResponseActionError('');
    setEditingResponseId(null);
    setEditResponseProposal('');
    setEditResponsePrice('');
    setEditResponseTimeline('');
    setConfirmingAction(null);
    setBlockedResponses({});
    setStaleCheck(null);
  }, [context]);

  function beginMutation() {
    loadGeneration.current++;
    mutationPending.current = true;
    return contextEpoch.current;
  }

  function isCurrentMutation(epoch: number) {
    return isAuthSessionOwner(owner) && visitActive.current && epoch === contextEpoch.current && currentContext.current === context;
  }

  const [responseDraft, setResponseDraft] = useState(EMPTY_RESPONSE_DRAFT);
  const { proposal, proposedPrice, timeline } = responseDraft;
  const [submittingResponse, setSubmittingResponse] = useState(false);
  const [checkingResponse, setCheckingResponse] = useState(false);
  const [responseError, setResponseError] = useState('');
  const responseAttempt = useRef<ResponseAttempt | null>(null);
  const responseOperation = useRef<AbortController | null>(null);
  const confirmedResponse = useRef<{ requestId: string; responseId: string; key?: string } | null>(null);
  const serverConfirmation = useRef<{ context: string; requestId: string } | null>(null);
  const admission = useContext(RespondContinuity);
  const [wasConnected, setWasConnected] = useState(false);
  const needsCheckpoint = Boolean(admission) || wasConnected;
  const setup = admission?.sellerSetup;
  const setupAdmission = setup?.intent ? admission : null;
  const waitingForSetupProjection = Boolean(setupAdmission &&
    (!requestRecord.verified || (requestRecord.heldFor && requestRecord.heldFor !== setupAdmission)));
  const admissionTarget = admission && hydrated && requestRecord.context === context && !isOwner
    && !waitingForSetupProjection && (!setup?.intent || request)
    ? requestRecord.resourceId : undefined;
  const checkpoint = useRef<RespondCheckpoint | null>(null);
  const writingReceipt = useRef(false);
  const expiryWatch = useRef<{ schedule: () => void; stop: () => void } | null>(null);
  const [checkpointReady, setCheckpointReady] = useState(false);
  const [checkpointError, setCheckpointError] = useState('');
  const [setupNavigationError, setSetupNavigationError] = useState(false);

  const suspendCheckpoint = useCallback(() => {
    expiryWatch.current?.stop();
    expiryWatch.current = null;
    checkpoint.current?.release();
    checkpoint.current = null;
    responseAttempt.current = null;
    confirmedResponse.current = null;
    responseOperation.current?.abort();
    if (responseOperation.current) mutationPending.current = false;
    responseOperation.current = null;
    setCheckpointReady(false);
    setCheckpointError(CHECKPOINT_UNAVAILABLE);
    setResponseDraft(emptyRespondDraft());
    setSubmittingResponse(false);
    setCheckingResponse(false);
    setResponseError('');
  }, []);

  const readCheckpoint = useCallback(() => {
    const handle = checkpoint.current;
    if (!handle || !isAuthSessionOwner(owner)) return null;
    const result = handle.read();
    const intent = setup?.intent;
    if (result.status === 'active' && result.snapshot.kind === 'respond') {
      if (!intent || (window.location.pathname === intent.scope.destination
        && isCurrentRespondSetup(setup.navigation, intent, intent.scope.destination))) {
        if (handle !== checkpoint.current || !isAuthSessionOwner(owner)) return null;
        expiryWatch.current?.schedule();
        return result.snapshot;
      }
      serverConfirmation.current = null;
    }
    if (result.status === 'revoked') serverConfirmation.current = null;
    suspendCheckpoint();
    return null;
  }, [owner, setup, suspendCheckpoint]);

  const checkCheckpoint = useCallback(() => !needsCheckpoint || readCheckpoint() !== null, [needsCheckpoint, readCheckpoint]);

  const acceptCheckpoint = useCallback((action: Action) => {
    if (!checkpoint.current || !isAuthSessionOwner(owner)) return null;
    if (setup?.intent && !readCheckpoint()) return null;
    writingReceipt.current = action.type === 'resolve-response' && action.outcome === 'confirmed';
    let result: ReturnType<RespondCheckpoint['accept']>;
    try {
      result = checkpoint.current.accept(action);
    } finally {
      writingReceipt.current = false;
    }
    // Validation or sealing can fail after authorization shortens the cutoff.
    expiryWatch.current?.schedule();
    if (result.status === 'accepted' && result.snapshot.kind === 'respond') {
      setCheckpointError('');
      return result.snapshot;
    }
    if (result.status === 'storage-failed' || result.status === 'capacity' || result.status === 'invalid-transition') {
      setCheckpointError(CHECKPOINT_WRITE_FAILED);
    } else {
      if (result.status === 'revoked') serverConfirmation.current = null;
      suspendCheckpoint();
    }
    return null;
  }, [owner, readCheckpoint, setup, suspendCheckpoint]);

  useLayoutEffect(() => {
    responseAttempt.current = null;
    confirmedResponse.current = null;
    serverConfirmation.current = null;
    setResponseRecord(previous => previous?.context === context && previous.requestId === requestRecord.resourceId ? previous : null);
    setResponseDraft(needsCheckpoint ? emptyRespondDraft() : EMPTY_RESPONSE_DRAFT);
    setSubmittingResponse(false);
    setCheckingResponse(false);
    setResponseError('');
    setSetupNavigationError(false);
    setCheckpointReady(false);
    setCheckpointError('');
    if (admission) {
      setWasConnected(true);
      const accountId = isAuthenticated ? userId : null;
      if (admissionTarget === admission.options.scope.resourceId && admission.authOwner === owner && accountId !== undefined) {
        const storage = admission.options.storage;
        const destination = admission.options.scope.destination;
        const opened = openRespondCheckpoint({
          ...admission,
          options: {
            ...admission.options,
            storage: {
              getItem: slot => storage.getItem(slot),
              removeItem: slot => storage.removeItem(slot),
              setItem(slot, sealed) {
                try {
                  storage.setItem(slot, sealed);
                } catch (error) {
                  // A receipt write can commit before the storage adapter reports failure.
                  if (!writingReceipt.current || storage.getItem(slot) !== sealed) throw error;
                }
              },
            },
          },
        }, accountId, () => {
          const auth = useAuthStore.getState();
          return auth.hydrated && isAuthSessionOwner(owner) && auth.isAuthenticated === isAuthenticated
            && (!isAuthenticated || auth.user?.id === accountId);
        }, window.location.pathname === destination && slug === admissionTarget ? destination : undefined);
        if (opened.status === 'ready') {
          const { checkpoint: handle, snapshot } = opened;
          checkpoint.current = handle;
          setCheckpointReady(true);
          setResponseDraft(snapshot.draft);
          // A detail read that discovered the resource may already have read the list.
          setResponseRecord(null);
          setResponseRead(null);
          setResponseReload(reload => reload + 1);
          if (snapshot.confirmation) {
            confirmedResponse.current = { ...snapshot.confirmation, requestId: admissionTarget };
          }
          const submission = snapshot.submission;
          if (submission) {
            responseAttempt.current = {
              ...submission, requestId: admissionTarget,
              payload: Object.freeze(submission.payload), draft: Object.freeze(submission.draft),
            };
            setResponseError(submission.outcome === 'conflict' ? QUOTE_CONFLICT
              : submission.outcome === 'unconfirmed' ? QUOTE_NOT_CONFIRMED : 'Quote not recorded. Your entered quote is preserved.');
          }
          const now = admission.options.now ?? Date.now;
          let timer: ReturnType<typeof setTimeout> | undefined;
          let scheduledDeadline: number | undefined;
          const revalidate = () => {
            if (checkpoint.current !== handle) return;
            if (!isAuthSessionOwner(owner)) suspendCheckpoint();
            else readCheckpoint();
          };
          let unsubscribe: (() => void) | undefined;
          const schedule = () => {
            const deadline = handle.deadline();
            if (scheduledDeadline === deadline) return;
            clearTimeout(timer);
            scheduledDeadline = deadline;
            timer = setTimeout(() => {
              scheduledDeadline = undefined;
              revalidate();
            }, Math.max(0, deadline - now()));
          };
          window.addEventListener('pageshow', revalidate);
          window.addEventListener('pagehide', suspendCheckpoint);
          document.addEventListener('visibilitychange', revalidate);
          expiryWatch.current = {
            schedule,
            stop: () => {
              clearTimeout(timer);
              unsubscribe?.();
              window.removeEventListener('pageshow', revalidate);
              window.removeEventListener('pagehide', suspendCheckpoint);
              document.removeEventListener('visibilitychange', revalidate);
            },
          };
          try {
            unsubscribe = setup?.navigation.subscribe(revalidate);
          } catch {
            suspendCheckpoint();
          }
          if (checkpoint.current !== handle) unsubscribe?.();
          else schedule();
        } else {
          setCheckpointError(CHECKPOINT_UNAVAILABLE);
        }
      } else if (requestRecord.resourceId && !waitingForSetupProjection) {
        setCheckpointError(CHECKPOINT_UNAVAILABLE);
      }
    } else if (needsCheckpoint) {
      setCheckpointError(CHECKPOINT_UNAVAILABLE);
    }
    return () => {
      expiryWatch.current?.stop();
      expiryWatch.current = null;
      // An authoritative retirement can arrive with the scope change.
      checkpoint.current?.read();
      checkpoint.current?.release();
      checkpoint.current = null;
      if (responseOperation.current) {
        responseOperation.current.abort();
        responseOperation.current = null;
        mutationPending.current = false;
      }
    };
  }, [context, requestRecord.resourceId, waitingForSetupProjection, admission, admissionTarget, needsCheckpoint, owner, userId, isAuthenticated, readCheckpoint, setup, slug, suspendCheckpoint]);

  const showOwnerResponseList = isOwner && responses.length > 0;
  const showPublicResponseCount = hasResponseCount && !showOwnerResponseList;
  const privatePublication = Boolean(request && hasPrivatePublication(request));
  const gatedPublication = isOwner && privatePublication && buyerRequestAnonymizationEnabled();
  const preparation = gatedPublication && !previewInvalidated ? request?.publication_preparation : null;
  const preview = exactPublicationPreview(preparation);
  const canPreparePreview = gatedPublication && request?.publication_preparation?.status === 'unprepared';
  const currentVersionIsPublic = Boolean(request?.published_at && request.slug && request.publication_decision === 'eligible');
  const ownResponses = isOwner ? [] : responses;
  const responseRefusal = request?.response_refusal || null;
  const isOpenForResponses = request?.status === 'open' || request?.status === 'responses_received';
  const readiness = useRespondReadiness(admission, Boolean(checkpointReady && isAuthenticated && !isOwner
    && isOpenForResponses && !responseRefusal && !readError && requestRecord.verified), userId);
  const listStatus = responseRead?.context === context && responseRead.user === user && responseRead.requestId === requestId
    ? responseRead.status : null;
  const canCheckResponse = hydrated && isAuthenticated && userId && !isOwner && !responseRefusal
    && (!needsCheckpoint || checkpointReady) && (listStatus === 'ready' || listStatus === 'failed');
  const attempt = responseAttempt.current;
  const checkpointConfirmed = checkpointReady && Boolean(confirmedResponse.current?.key)
    && confirmedResponse.current?.requestId === requestId;
  const receiptPending = checkpointConfirmed && attempt?.payload.client_response_id === confirmedResponse.current?.key;
  const editedUnconfirmedDraft = !checkpointConfirmed && attempt && attempt.outcome !== 'refused' && !sameResponseDraft(attempt.draft, responseDraft);
  const blocksResponse = !canCheckResponse || !isOpenForResponses || listStatus !== 'ready'
    || loadedResponses === null || ownResponses.length > 0 || !proposal.trim() || editedUnconfirmedDraft
    || (needsCheckpoint && (!checkpointReady || checkpointConfirmed || attempt?.outcome === 'conflict'
      || readiness.status !== 'ready'));
  const conflictReceipt = attempt?.outcome === 'conflict' ? attempt.conflictingResponseId : undefined;
  const receiptId = confirmedResponse.current?.responseId ?? conflictReceipt;
  const receipts = ownResponses.filter(row => receiptId ? row.id === receiptId : !attempt);
  const showReceipt = !isOwner && (checkpointConfirmed || ((!needsCheckpoint || checkpointReady)
    && (listStatus === 'ready' || listStatus === 'failed') && receipts.length > 0));
  const existingSavedQuote = needsCheckpoint && showReceipt && !attempt && !receiptId;
  const showSuspendedSuccess = hydrated && isAuthenticated && !checkpointReady && checkpointError === CHECKPOINT_UNAVAILABLE
    && serverConfirmation.current?.context === context && serverConfirmation.current.requestId === requestId
    && isAuthSessionOwner(owner);
  const staleZeroResponseCount = responseCount === 0 && showReceipt && confirmedResponse.current?.requestId === requestId;
  const lastCheckTime = checkedTime(request?.publication_checked_at);
  const nextCheckTime = checkedTime(request?.publication_retry_at);

  function startEditing() {
    if (!isOwner || !request || !['draft', 'open'].includes(request.status) || publishing || deleting || updatingPublication) return;
    const fields = request.draft_fields ?? request;
    setEditTitle(fields.title || '');
    setEditDescription(fields.description);
    setEditCategories(fields.categories.join(', '));
    setEditFormats(fields.format_preferences.join(', '));
    setEditRegulatory(fields.regulatory_requirements?.join(', ') || '');
    setEditProvenance(fields.provenance_requirements || '');
    setEditError('');
    setEditing(true);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!isOwner || !request || !['draft', 'open'].includes(request.status) || !editing || mutationPending.current || savingEdit || publishing || deleting || updatingPublication) return;
    const splitList = (value: string) => value.split(',').map((item) => item.trim()).filter(Boolean);
    setSavingEdit(true);
    setEditError('');
    if (privatePublication) {
      setPreviewInvalidated(true);
      setPreparationError('');
    }
    const epoch = beginMutation();
    try {
      const updated = await updateDataRequest(request.id, {
        title: editTitle.trim(),
        description: editDescription.trim(),
        categories: parseRequestCategories(editCategories),
        format_preferences: splitList(editFormats),
        regulatory_requirements: splitList(editRegulatory),
        provenance_requirements: editProvenance.trim(),
      });
      if (!isCurrentMutation(epoch)) return;
      setRequest(updated);
      setPreviewInvalidated(false);
      setEditing(false);
      toast(hasPrivatePublication(updated)
        ? 'Draft changes saved. Prepare a new preview when you’re ready.'
        : 'Request changes saved. Review the public visibility status before confirming.', 'success');
    } catch (err) {
      if (!isCurrentMutation(epoch)) return;
      const detail = !privatePublication && err instanceof AxiosError ? err.response?.data?.detail : null;
      const message = typeof detail === 'string'
        ? detail
        : Array.isArray(detail)
          ? detail.map((item: { loc?: (string | number)[]; msg?: string }) => {
              const field = item.loc?.filter((part) => part !== 'body').join('.') || 'Field';
              return `${field}: ${item.msg || 'invalid value'}`;
            }).join('; ')
          : 'Please try again.';
      setEditError(`Could not save request. ${message}`);
    } finally {
      if (isCurrentMutation(epoch)) {
        mutationPending.current = false;
        setSavingEdit(false);
      }
    }
  }

  const settleResponseReceipt = useCallback((attempt: ResponseAttempt, responseId: string) => {
    const key = attempt.payload.client_response_id;
    acceptCheckpoint({ type: 'resolve-response', key, outcome: 'confirmed', responseId });
    const saved = readCheckpoint();
    if (saved?.confirmation?.key === key && saved.confirmation.responseId === responseId) {
      responseAttempt.current = null;
      setResponseDraft(saved.draft);
    }
  }, [acceptCheckpoint, readCheckpoint]);

  const recordResponse = useCallback((requestId: string, attempt: ResponseAttempt, response: DataRequestResponse) => {
    if (responseAttempt.current !== attempt || attempt.requestId !== requestId || attempt.accountId !== userId
      || !isAuthSessionOwner(owner)) return false;
    const key = attempt.payload.client_response_id;
    if (needsCheckpoint) {
      if (!checkpoint.current || useAuthStore.getState().user !== user) return false;
      serverConfirmation.current = { context, requestId };
      settleResponseReceipt(attempt, response.id);
      if (!checkpoint.current || !isAuthSessionOwner(owner) || useAuthStore.getState().user !== user) return false;
    } else {
      setResponseDraft(draft => sameResponseDraft(draft, attempt.draft) ? EMPTY_RESPONSE_DRAFT : draft);
      responseAttempt.current = null;
    }
    confirmedResponse.current = { requestId, responseId: response.id, key: needsCheckpoint ? key : undefined };
    setResponseRecord(existing => ({
      context, requestId, buyer: false,
      items: mergeSupplierResponses(existing?.context === context && existing.requestId === requestId && !existing.buyer ? existing.items : [], [response]),
    }));
    setResponseError('');
    setQuoteRevision(revision => revision + 1);
    return true;
  }, [context, needsCheckpoint, owner, settleResponseReceipt, user, userId]);

  const applySupplierResponses = useCallback((saved: DataRequestResponse[], requestId: string, userId: string, mayReconcile: boolean) => {
    if (!checkCheckpoint()) return;
    const active = responseAttempt.current?.requestId === requestId ? responseAttempt.current : null;
    const confirmed = confirmedResponse.current?.requestId === requestId ? confirmedResponse.current : null;
    const key = active?.payload.client_response_id ?? confirmed?.key;
    const exact = key && (!needsCheckpoint || mayReconcile) ? exactResponse(saved, key, requestId, userId) : null;
    const visible = saved.filter(row => (row.client_response_id == null || row.client_response_id !== key)
      && (!confirmed?.key || row.id !== confirmed.responseId)
      && (!needsCheckpoint || row.id !== active?.conflictingResponseId)).map(visibleResponse);
    if (!confirmed && active && exact) {
      if (active.outcome === 'conflict') active.conflictingResponseId = exact.id;
      visible.push(exact);
    }
    if (confirmed?.key && exact?.id === confirmed.responseId) visible.push(exact);
    setResponseRecord(existing => ({
      context, requestId, buyer: false,
      items: mergeSupplierResponses(existing?.context === context && existing.requestId === requestId && !existing.buyer ? existing.items : [], visible),
    }));
    if (!confirmed && active?.outcome === 'unconfirmed' && exact) recordResponse(requestId, active, exact);
  }, [checkCheckpoint, context, needsCheckpoint, recordResponse]);

  const loadData = useCallback(async () => {
    const generation = ++loadGeneration.current;
    const epoch = contextEpoch.current;
    const startedDuringMutation = mutationPending.current;
    const isCurrent = () => isAuthSessionOwner(owner) && visitActive.current && !startedDuringMutation && epoch === contextEpoch.current && currentContext.current === context && generation === loadGeneration.current;
    if (isCurrent()) {
      setBuyerResponsesLoaded(false);
      setResponseRead(null);
    }
    const requestToken = useAuthStore.getState().token;
    try {
      const result = await getDataRequest(slug);
      if (!isCurrent()) return;
      const data = result && hasPrivatePublication(result) && (!isAuthenticated || userId !== result.buyer_id) ? null : result;
      setRequest(data);
      setReadError(null);
      setPreviewInvalidated(false);
      setPreparationError('');

      // The API restricts nonowners to their own supplier responses.
      if (data && isAuthenticated && user && userId) {
        const read = { context, user, requestId: data.id };
        const readHandle = checkpoint.current;
        setResponseRead({ ...read, status: 'loading' });
        let resps: DataRequestResponse[] | null = null;
        try {
          resps = await getDataRequestResponses(data.id);
        } catch {
          // Retain the detail and offer a retry when only the list read fails.
        }
        if (!isCurrent()) return;
        // The public detail endpoint can fall back to an anonymous projection.
        // If the protected list refreshed the token, resolve eligibility again.
        const listToken = useAuthStore.getState().token;
        const resolved = listToken === requestToken ? data : await getDataRequest(slug);
        if (!isCurrent()) return;
        if (!resolved || useAuthStore.getState().token !== listToken) throw new Error('Request eligibility changed during loading');
        setRequest(resolved);
        const buyer = userId === resolved.buyer_id;
        if (resolved.id !== data.id || !Array.isArray(resps) || !resps.every(row => matchesResponseScope(row, resolved.id, buyer ? undefined : userId))) {
          setResponseRead({ ...read, requestId: resolved.id, status: 'failed' });
          setSettledLoad(generation);
          return;
        }
        if (buyer) {
          setResponseRecord({ context, requestId: resolved.id, buyer: true, items: resps.map(visibleResponse) });
          setBuyerResponsesLoaded(true);
        } else if (!needsCheckpoint || (readHandle === checkpoint.current && useAuthStore.getState().user === user)) {
          applySupplierResponses(resps, resolved.id, userId, !resolved.response_refusal);
        }
        setResponseRead({ ...read, status: 'ready' });
        setSettledLoad(generation);
      }
    } catch (err) {
      if (isCurrent()) {
        const status = err instanceof AxiosError ? err.response?.status : undefined;
        const unavailable = status !== 410 && status !== 404 && status !== 403;
        // Keep the already verified projection for the live handle only. The error
        // view hides it until a successful retry, which can retain an edited revision.
        const transient = status === undefined || status === 429 || status >= 500;
        if (transient && setupAdmission && checkpoint.current && useAuthStore.getState().token === requestToken) {
          setRequestRecord(previous => previous.context === context && previous.verified
            ? { ...previous, heldFor: setupAdmission } : { context, value: null, verified: false });
        } else {
          setRequest(null, unavailable);
        }
        setReadError(status === 410 ? 'gone' : status === 404 || status === 403 ? null : 'unavailable');
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [slug, context, user, userId, isAuthenticated, needsCheckpoint, setupAdmission, applySupplierResponses]);

  useEffect(() => {
    if (!waitForResponseAuth) loadData();
    return () => { loadGeneration.current++; };
  }, [loadData, responseReload, waitForResponseAuth]);

  async function retryRead() {
    if (retryPending.current || mutationPending.current) return;
    retryPending.current = true;
    const epoch = contextEpoch.current;
    setLoading(true);
    try {
      await loadData();
    } finally {
      if (isCurrentMutation(epoch)) retryPending.current = false;
    }
  }

  async function handlePublish() {
    if (!isOwner || !request || (privatePublication && (!canPreparePreview || preparationError)) || mutationPending.current || editing || savingEdit || publishing || deleting || updatingPublication) return;
    const epoch = beginMutation();
    setPublishing(true);
    setPreparationError('');
    try {
      const updated = await publishDataRequest(request.id);
      if (!isCurrentMutation(epoch)) return;
      if (gatedPublication) {
        const servingSlug = request.published_at ? request.slug : null;
        if (updated.id !== request.id || updated.buyer_id !== userId || updated.slug !== servingSlug
          || !updated.publication_preparation || updated.publication_preparation.status === 'approved'
          || (updated.publication_decision === 'eligible' && !currentVersionIsPublic)) {
          setPreparationError('Could not load the private preview. Refresh the request and try again.');
          return;
        }
        setRequest(updated);
        setPreviewInvalidated(false);
        return;
      }
      setRequest(updated);
      toast(
        updated.publication_decision === 'eligible'
          ? 'Your request is open and available to the market.'
          : 'Your request is open. Review the public visibility step below.',
        'success'
      );
    } catch (err) {
      if (!isCurrentMutation(epoch)) return;
      if (gatedPublication) {
        setPreparationError('Could not prepare the request. Refresh the request to check its status.');
      } else if (err instanceof AxiosError) {
        toast(err.response?.data?.detail || 'Failed to publish.', 'error');
      } else {
        toast('An unexpected error occurred.', 'error');
      }
    } finally {
      if (isCurrentMutation(epoch)) {
        mutationPending.current = false;
        setPublishing(false);
      }
    }
  }

  async function handleDelete() {
    if (!request || mutationPending.current || editing || savingEdit || publishing || deleting || updatingPublication) return;
    const epoch = beginMutation();
    setDeleting(true);
    try {
      await deleteDataRequest(request.id);
      if (!isCurrentMutation(epoch)) return;
      toast('Data request deleted.', 'success');
      router.push('/dashboard/requests');
    } catch (err) {
      if (!isCurrentMutation(epoch)) return;
      if (privatePublication) {
        toast('Could not delete the request. Refresh to check its status.', 'error');
      } else if (err instanceof AxiosError) {
        toast(err.response?.data?.detail || 'Failed to delete.', 'error');
      } else {
        toast('An unexpected error occurred.', 'error');
      }
    } finally {
      if (isCurrentMutation(epoch)) {
        mutationPending.current = false;
        setDeleting(false);
      }
    }
  }

  async function handleRenew() {
    if (!isOwner || !request || request.status !== 'expired' || mutationPending.current || retryPending.current || !isAuthSessionOwner(owner)) return;
    const epoch = beginMutation();
    setRenewing(true);
    try {
      const renewed = await renewDataRequest(request.id);
      if (!isCurrentMutation(epoch)) return;
      setRequest(renewed);
      setQuoteRevision(revision => revision + 1);
      toast('Request renewed.', 'success');
    } catch {
      if (isCurrentMutation(epoch)) toast('Could not confirm renewal. Reload this page to check the request status.', 'error');
    } finally {
      if (isCurrentMutation(epoch)) {
        mutationPending.current = false;
        setRenewing(false);
      }
    }
  }

  async function handleConfirmPublication() {
    const hash = preview?.public_content_hash ?? request?.public_content_hash;
    const policy = preview?.policy_version ?? request?.required_public_consent_policy_version;
    if (!isOwner || !request || !hash || !policy || (privatePublication && !preview) || mutationPending.current || editing || savingEdit || publishing || deleting || updatingPublication) return;
    const epoch = beginMutation();
    setUpdatingPublication(true);
    setPreparationError('');
    try {
      const updated = await confirmDataRequestPublication(
        request.id,
        hash,
        policy,
        ...(preview ? [preview.binding] as const : [])
      );
      if (!isCurrentMutation(epoch)) return;
      if (preview && (updated.id !== request.id || updated.buyer_id !== userId
        || updated.publication_decision !== 'eligible' || updated.slug !== preview.presentation.slug)) {
        setPreviewInvalidated(true);
        setPreparationError('Could not confirm publication. Refresh the request to check its status.');
        return;
      }
      setRequest(updated);
      if (preview) setPreviewInvalidated(true);
      toast(
        updated.publication_decision === 'eligible'
          ? 'Your request is now available to the market.'
          : 'Your publication choice was saved. The status below explains what happens next.',
        'success'
      );
    } catch (err) {
      if (!isCurrentMutation(epoch)) return;
      if (preview) {
        setPreviewInvalidated(true);
        setPreparationError(err instanceof AxiosError && err.response?.status === 409
          ? 'This preview is no longer current. Refresh the request and review the latest version.'
          : 'Could not confirm publication. Refresh the request to check its status.');
      } else if (err instanceof AxiosError) {
        toast(err.response?.data?.detail || 'Failed to update public visibility.', 'error');
      } else {
        toast('An unexpected error occurred.', 'error');
      }
    } finally {
      if (isCurrentMutation(epoch)) {
        mutationPending.current = false;
        setUpdatingPublication(false);
      }
    }
  }

  async function handleWithdrawPublication() {
    if (!request || mutationPending.current || editing || savingEdit || publishing || deleting || updatingPublication) return;
    const epoch = beginMutation();
    setUpdatingPublication(true);
    try {
      const updated = await withdrawDataRequestPublication(request.id);
      if (!isCurrentMutation(epoch)) return;
      setRequest(updated);
      if (privatePublication) setPreviewInvalidated(true);
      toast('Your request is now private.', 'success');
    } catch (err) {
      if (!isCurrentMutation(epoch)) return;
      if (privatePublication) {
        setPreviewInvalidated(true);
        setPreparationError('Could not make the request private. Refresh the request to check its status.');
      } else if (err instanceof AxiosError) {
        toast(err.response?.data?.detail || 'Failed to update public visibility.', 'error');
      } else {
        toast('An unexpected error occurred.', 'error');
      }
    } finally {
      if (isCurrentMutation(epoch)) {
        mutationPending.current = false;
        setUpdatingPublication(false);
      }
    }
  }

  function editResponseDraft(field: 'proposal' | 'proposedPrice' | 'timeline', value: string) {
    if (needsCheckpoint) {
      const current = readCheckpoint();
      if (current) updateResponseDraft({ ...current.draft, [field]: value });
    } else {
      setResponseDraft(draft => ({ ...draft, [field]: value }));
    }
  }

  function openSellerSetup() {
    if (!setup || !admission || !requestId || !userId || isOwner || responseRefusal || !isOpenForResponses
      || showReceipt || mutationPending.current || readiness.current() !== 'setup') return;
    const from = `/requests/${slug}`;
    const token = useAuthStore.getState().token;
    const current = () => visitActive.current && window.location.pathname === from
      && document.visibilityState !== 'hidden' && useAuthStore.getState().token === token && readiness.current() === 'setup';
    const snapshot = current() ? readCheckpoint() : null;
    const scope = admission.options.scope;
    const prepared = snapshot?.draft.open && snapshot.accountId === userId && scope.resourceId === requestId
      && prepareRespondSetup(setup.navigation, { scope, accountId: userId, revision: snapshot.revision }, from, '/dashboard');
    const latest = prepared && current() ? readCheckpoint() : null;
    if (!latest || latest.revision !== snapshot?.revision || !current()) {
      setSetupNavigationError(true);
      return;
    }
    suspendCheckpoint();
    router.push('/dashboard');
  }

  function updateResponseDraft(draft: RespondDraft) {
    if (!needsCheckpoint) {
      setResponseDraft(draft);
      return;
    }
    const saved = acceptCheckpoint({ type: 'edit-response', draft });
    if (saved) setResponseDraft(saved.draft);
  }

  function finishResponseOperation(token: string | null) {
    responseOperation.current = null;
    mutationPending.current = false;
    const auth = useAuthStore.getState();
    if (auth.token !== token || auth.user !== user) {
      setResponseRead(null);
      setResponseReload(reload => reload + 1);
    }
  }

  function retryResponseReceipt() {
    const pending = responseAttempt.current;
    const receipt = confirmedResponse.current;
    if (!pending || !receipt?.key || pending.payload.client_response_id !== receipt.key
      || pending.requestId !== requestId || receipt.requestId !== requestId || pending.accountId !== userId
      || isOwner || mutationPending.current || useAuthStore.getState().user !== user || !checkCheckpoint()) return;
    settleResponseReceipt(pending, receipt.responseId);
  }

  async function checkSavedResponse() {
    if (!request || !userId || !canCheckResponse || mutationPending.current || !isAuthSessionOwner(owner) || !checkCheckpoint()) return;
    if (listStatus === 'failed') {
      await retryRead();
      return;
    }
    const epoch = beginMutation();
    const operation = new AbortController();
    responseOperation.current = operation;
    setCheckingResponse(true);
    const token = useAuthStore.getState().token;
    const current = () => !operation.signal.aborted && isCurrentMutation(epoch);
    try {
      await readSavedResponse(request.id, userId, operation.signal, current);
    } finally {
      if (current()) {
        finishResponseOperation(token);
        setCheckingResponse(false);
      }
    }
  }

  async function readSavedResponse(requestId: string, userId: string, signal: AbortSignal, current: () => boolean) {
    if (!user || !current()) return;
    const read = { context, user, requestId };
    const token = useAuthStore.getState().token;
    try {
      const saved = await getDataRequestResponses(requestId, signal);
      const auth = useAuthStore.getState();
      if (!current() || token !== auth.token || user !== auth.user) return;
      if (!Array.isArray(saved) || !saved.every(row => matchesResponseScope(row, requestId, userId))) return;
      applySupplierResponses(saved, requestId, userId, !responseRefusal);
      setResponseRead({ ...read, status: 'ready' });
    } catch {
      if (current() && (listStatus === 'failed' || responseAttempt.current?.outcome === 'refused')) {
        setResponseRead({ ...read, status: 'failed' });
      }
    }
  }

  async function handleSubmitResponse(e: React.FormEvent) {
    e.preventDefault();
    if (!request || !userId || blocksResponse || mutationPending.current || confirmedResponse.current?.requestId === request.id
      || !isAuthSessionOwner(owner) || !checkCheckpoint() || (needsCheckpoint && readiness.current() !== 'ready')) return;
    const previous = responseAttempt.current;
    const retriesOriginal = previous && sameResponseDraft(previous.draft, responseDraft);
    if (previous && previous.outcome !== 'refused' && !retriesOriginal) return;

    const submittedProposal = proposal.trim();
    const submittedTimeline = timeline.trim();
    // Pydantic counts Unicode code points in the submitted strings.
    const proposalLength = Array.from(submittedProposal).length;
    if (proposalLength < 20 || proposalLength > 5000) {
      setResponseError(PROPOSAL_LENGTH_GUIDANCE);
      return;
    }
    if (Array.from(submittedTimeline).length > 100) {
      setResponseError(TIMELINE_LENGTH_GUIDANCE);
      return;
    }

    const price = proposedPrice === '' ? undefined : Number(proposedPrice);
    if (price !== undefined && (!PRICE_PATTERN.test(proposedPrice) || price >= 10_000_000_000)) {
      setResponseError(PRICE_GUIDANCE);
      return;
    }

    const attempt: ResponseAttempt = retriesOriginal ? previous : {
      requestId: request.id,
      accountId: userId,
      draft: Object.freeze({ ...responseDraft }),
      payload: Object.freeze({
        client_response_id: crypto.randomUUID(),
        proposal: submittedProposal,
        proposed_price: price,
        proposed_timeline: submittedTimeline || undefined,
      }),
      outcome: 'refused',
    };
    const previousOutcome = attempt.outcome;
    const key = attempt.payload.client_response_id;
    if (needsCheckpoint) {
      if (useAuthStore.getState().user !== user) return;
      if (!acceptCheckpoint({ type: 'dispatch-response', submission: attempt })) return;
      attempt.outcome = 'unconfirmed';
    }
    responseAttempt.current = attempt;
    const epoch = beginMutation();
    const operation = new AbortController();
    responseOperation.current = operation;
    const token = useAuthStore.getState().token;
    const current = () => !operation.signal.aborted && isCurrentMutation(epoch);
    setSubmittingResponse(true);
    setResponseError('');
    try {
      const response = await submitDataRequestResponse(request.id, attempt.payload, operation.signal);
      if (!current()) return;
      if (needsCheckpoint && (!checkCheckpoint() || useAuthStore.getState().token !== token || useAuthStore.getState().user !== user)) {
        if (current()) setResponseError(QUOTE_NOT_CONFIRMED);
        return;
      }
      const exact = exactResponse([response], key, request.id, userId);
      if (!exact) throw new Error('Unconfirmed response');
      if (recordResponse(request.id, attempt, exact) && previousOutcome === 'refused' && hasResponseCount) {
        setRequest({ ...request, response_count: responseCount + 1 });
      }
    } catch (err) {
      if (!current() || !checkCheckpoint()) return;
      if (needsCheckpoint && (useAuthStore.getState().token !== token || useAuthStore.getState().user !== user)) {
        attempt.outcome = 'unconfirmed';
        setResponseError(QUOTE_NOT_CONFIRMED);
        return;
      }
      const status = err instanceof AxiosError ? err.response?.status : undefined;
      const detail: unknown = err instanceof AxiosError ? err.response?.data?.detail : undefined;
      if (needsCheckpoint && status === 403 && detail && typeof detail === 'object'
        && 'error' in detail && detail.error === 'capability_required') readiness.refresh();
      const code = detail && typeof detail === 'object' && 'code' in detail ? detail.code : undefined;
      const mediationRefusal = (status === 429 && code === 'llm_budget_exhausted')
        || (status === 503 && code === 'request_mediation_unavailable');
      const refused = status === 400 || status === 401 || status === 403 || status === 422 || mediationRefusal
        || (status === 404 && detail === 'Data request not found');
      const keyConflict = status === 409 && typeof detail === 'string' && detail.includes('client_response_id');
      if (keyConflict || previousOutcome === 'conflict') {
        if (needsCheckpoint) acceptCheckpoint({ type: 'resolve-response', key, outcome: 'conflict' });
        attempt.outcome = 'conflict';
        setResponseError(QUOTE_CONFLICT);
      } else {
        // Even a replay-checked refusal can finish while an earlier send is still in mediation.
        const definitive = refused && previousOutcome === 'refused';
        attempt.outcome = definitive && (!needsCheckpoint || acceptCheckpoint({ type: 'resolve-response', key, outcome: 'refused' }))
          ? 'refused' : 'unconfirmed';
        if (refused && attempt.outcome === 'unconfirmed') {
          const retryStatus = definitive ? 'The service refused the submission.'
            : status === 401 ? 'The retry requires session verification.' : 'The service refused the retry.';
          setResponseError(`${retryStatus} ${QUOTE_NOT_CONFIRMED}`);
        } else {
          setResponseError(quoteErrorMessage(status, detail, key, refused));
        }
      }
      if (attempt.outcome !== 'refused' || status === 401) {
        await readSavedResponse(request.id, userId, operation.signal, current);
      }
    } finally {
      if (current()) {
        finishResponseOperation(token);
        setSubmittingResponse(false);
      }
    }
  }

  const canAcceptQuotes = request?.status === 'responses_received';
  const requestStatus = request?.status;
  // An open accept confirmation closes as soon as the request leaves responses_received.
  useEffect(() => {
    if (requestStatus !== 'responses_received') setConfirmingAction(current => current?.status === 'accepted' ? null : current);
  }, [requestStatus]);
  // A buyer confirmation closes when its quote is no longer under review.
  const confirmingQuoteStatus = confirmingAction && isOwner ? responses.find(item => item.id === confirmingAction.id)?.status : undefined;
  useEffect(() => {
    if (isOwner && confirmingQuoteStatus !== 'under_review') {
      setConfirmingAction(current => current && current.status !== 'withdrawn' ? null : current);
    }
  }, [isOwner, confirmingQuoteStatus]);

  useEffect(() => {
    if (!staleCheck || !request || settledLoad <= staleCheck.generation) return;
    const quote = responses.find(item => item.id === staleCheck.responseId);
    if (quoteState(quote) !== staleCheck.quote || request.status !== staleCheck.request) setResponseActionError(QUOTE_CHANGED);
    setStaleCheck(null);
  }, [staleCheck, settledLoad, request, responses]);

  if (responseSignInHref && waitForResponseAuth && hydrated) {
    return (
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-16 text-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-2">Sign in to see this response</h1>
        <p className="text-gray-500 mb-6">Use the account that received the email.</p>
        <Link
          href={responseSignInHref}
          className="rounded-lg bg-[#3F51B5] px-6 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0]"
        >
          Sign in
        </Link>
      </div>
    );
  }

  if (waitForResponseAuth || loading || requestRecord.context !== context) {
    return (
      <div role="status" aria-label="Loading request" className="flex min-h-[60vh] items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3F51B5] border-t-transparent" />
      </div>
    );
  }

  if (!request || readError === 'unavailable') {
    const loginHref = responseSignInHref ?? `/login?redirect=${encodeURIComponent(ownerRequestHref({ id: slug, slug: null }))}`;
    // Signed out, a private draft and a missing request read the same, so the page never confirms that one exists.
    const offerSignIn = !readError && !isAuthenticated && isRequestId(slug);
    return (
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-16 text-center">
        <h1 className="text-2xl font-bold text-gray-900 mb-2">{readError === 'gone' ? 'Request no longer available' : readError === 'unavailable' ? 'Request could not be loaded' : 'Request not found'}</h1>
        <p className="text-gray-500 mb-6">{readError === 'gone' ? 'This request is no longer available.' : readError === 'unavailable' ? 'This request is temporarily unavailable. Try loading it again.' : offerSignIn ? 'If this is your private request, please sign in to continue. Otherwise, it was removed or does not exist.' : 'This data request was removed or does not exist.'}</p>
        {readError === 'unavailable' && (
          <button type="button" onClick={retryRead} className="mr-3 rounded-lg border border-gray-300 px-6 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50">
            Retry
          </button>
        )}
        {offerSignIn && (
          <Link href={loginHref} className="mr-3 text-sm text-[#3F51B5] underline">
            Sign in to continue
          </Link>
        )}
        <a
          href={boardHref}
          className="rounded-lg bg-[#3F51B5] px-6 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0]"
        >
          Browse Requests
        </a>
      </div>
    );
  }

  const urgencyCss = URGENCY_BADGE[request.urgency] || URGENCY_BADGE.low;
  const statusCss = STATUS_BADGE[request.status] || STATUS_BADGE.draft;
  const showPublicResponseStatus = !isOwner && showPublicResponseCount;
  const publicResponseStatus = isOpenForResponses
    ? (responseRefusal ? 'Responses unavailable' : 'Open for responses')
    : 'Closed to responses';
  const canConfirmPublication =
    !privatePublication && Boolean(request.public_content_hash) &&
    Boolean(request.required_public_consent_policy_version) &&
    ['public_consent_required', 'public_content_changed', 'consent_withdrawn'].includes(
      request.publication_reason || ''
    );
  const canWithdrawPublication = request.public_consent_status === 'consented';

  const priceRange =
    request.price_range_min != null || request.price_range_max != null
      ? `${request.price_range_min != null ? `$${request.price_range_min.toLocaleString()}` : ''}${request.price_range_min != null && request.price_range_max != null ? ' – ' : ''}${request.price_range_max != null ? `$${request.price_range_max.toLocaleString()}` : ''} ${request.currency || 'USD'}`
      : null;

  function mergeUpdatedResponse(targetResponseId: string, updated: DataRequestResponse) {
    if (!request || !updated || updated.id !== targetResponseId) return;
    const ownerView = isOwner;
    const targetRequestId = request.id;
    setResponseRecord(previous => previous && previous.context === context && previous.requestId === targetRequestId
      && previous.buyer === ownerView ? {
        ...previous,
        items: previous.items.map(item => item.id === targetResponseId ? { ...item, ...visibleResponse(updated) } : item),
      } : previous);
  }

  async function handleResponseStatus(targetResponseId: string, nextStatus: ResponseAction) {
    if (!request || !userId || responseActionId || mutationPending.current || !isAuthSessionOwner(owner)) return;
    if (nextStatus === 'accepted' && request.status !== 'responses_received') return;
    const acted = request;
    const actedQuote = responses.find(item => item.id === targetResponseId);
    const epoch = beginMutation();
    setConfirmingAction(null);
    setResponseActionId(targetResponseId);
    setResponseActionError('');
    setStaleCheck(null);
    let reload = false;
    try {
      const updated = await updateDataRequestResponse(targetResponseId, { status: nextStatus });
      if (!isCurrentMutation(epoch)) return;
      mergeUpdatedResponse(targetResponseId, updated);
      if (nextStatus === 'accepted') {
        // The service matches the request and rejects every other open quote in the same write.
        setRequest({ ...acted, status: 'matched' }, true);
        setResponseRecord(previous => previous && previous.context === context && previous.requestId === acted.id ? {
          ...previous,
          items: previous.items.map(item => item.id !== targetResponseId && OPEN_RESPONSE_STATUSES.has(item.status)
            ? { ...item, status: 'rejected' } : item),
        } : previous);
      }
      setQuoteRevision(revision => revision + 1);
      toast(RESPONSE_ACTION_DONE[nextStatus], 'success');
    } catch (err) {
      if (!isCurrentMutation(epoch)) return;
      const failure = responseActionFailure(err);
      if (failure.block) setBlockedResponses(previous => ({ ...previous, [targetResponseId]: failure.message }));
      else if (failure.message === QUOTE_CHANGED) {
        setResponseActionError(QUOTE_CHANGE_REFUSED);
        setStaleCheck({ responseId: targetResponseId, quote: quoteState(actedQuote), request: acted.status, generation: loadGeneration.current });
      } else setResponseActionError(failure.message);
      reload = failure.reload;
    } finally {
      if (isCurrentMutation(epoch)) {
        mutationPending.current = false;
        setResponseActionId(null);
        // Another tab or an unconfirmed write can leave this view stale.
        if (reload) setResponseReload(value => value + 1);
      }
    }
  }

  function handleStartEditResponse(resp: DataRequestResponse) {
    if (responseActionId || mutationPending.current) return;
    setConfirmingAction(null);
    setEditingResponseId(resp.id);
    setEditResponseProposal(resp.proposal);
    setEditResponsePrice(resp.proposed_price != null ? String(resp.proposed_price) : '');
    setEditResponseTimeline(resp.proposed_timeline ?? resp.timeline ?? '');
    setResponseActionError('');
  }

  async function handleSaveEditResponse(resp: DataRequestResponse) {
    if (!request || !userId || isOwner || responseActionId || mutationPending.current || !isAuthSessionOwner(owner)) return;
    const nextProposal = editResponseProposal.trim();
    const nextTimeline = editResponseTimeline.trim();
    const nextPrice = editResponsePrice.trim();
    const proposalLength = Array.from(nextProposal).length;
    if (proposalLength < 20 || proposalLength > 5000) {
      setResponseActionError(PROPOSAL_LENGTH_GUIDANCE);
      return;
    }
    if (Array.from(nextTimeline).length > 100) {
      setResponseActionError(TIMELINE_LENGTH_GUIDANCE);
      return;
    }
    if (nextPrice !== '' && (!PRICE_PATTERN.test(nextPrice) || Number(nextPrice) >= 10_000_000_000)) {
      setResponseActionError(PRICE_GUIDANCE);
      return;
    }
    const savedTimeline = resp.proposed_timeline ?? resp.timeline ?? '';
    // The service ignores empty values, so a cleared field would silently keep its old value.
    if ((nextPrice === '' && resp.proposed_price != null && resp.proposed_price !== '') || (nextTimeline === '' && savedTimeline)) {
      setResponseActionError('A saved price or timeline cannot be removed. Enter a value.');
      return;
    }
    const payload: UpdateDataRequestResponsePayload = {
      ...(nextProposal !== resp.proposal.trim() ? { proposal: nextProposal } : {}),
      ...(nextPrice !== '' && Number(nextPrice) !== Number(resp.proposed_price ?? NaN) ? { proposed_price: Number(nextPrice) } : {}),
      ...(nextTimeline !== '' && nextTimeline !== savedTimeline.trim() ? { proposed_timeline: nextTimeline } : {}),
    };
    if (Object.keys(payload).length === 0) {
      setEditingResponseId(null);
      setResponseActionError('');
      return;
    }
    const acted = request;
    const epoch = beginMutation();
    setResponseActionId(resp.id);
    setResponseActionError('');
    setStaleCheck(null);
    let reload = false;
    try {
      const updated = await updateDataRequestResponse(resp.id, payload);
      if (!isCurrentMutation(epoch)) return;
      mergeUpdatedResponse(resp.id, updated);
      setEditingResponseId(null);
      setQuoteRevision(revision => revision + 1);
      toast('Quote updated.', 'success');
    } catch (err) {
      if (!isCurrentMutation(epoch)) return;
      const failure = responseActionFailure(err);
      if (failure.block) {
        setEditingResponseId(null);
        setBlockedResponses(previous => ({ ...previous, [resp.id]: failure.message }));
      } else if (failure.message === QUOTE_CHANGED) {
        setResponseActionError(QUOTE_CHANGE_REFUSED);
        setStaleCheck({ responseId: resp.id, quote: quoteState(resp), request: acted.status, generation: loadGeneration.current });
      } else {
        // Typed changes stay in the form unless the quote can no longer be edited.
        setResponseActionError(failure.message);
      }
      reload = failure.reload;
    } finally {
      if (isCurrentMutation(epoch)) {
        mutationPending.current = false;
        setResponseActionId(null);
        if (reload) setResponseReload(value => value + 1);
      }
    }
  }

  const ownerResponseSummaries = isOwner && responses.length > 0
    ? Object.fromEntries(responses.map(resp => [resp.id, {
      price: resp.proposed_price ?? null,
      timeline: resp.proposed_timeline ?? resp.timeline ?? null,
      status: resp.status,
    }]))
    : undefined;
  // Seller controls stay off while the page cannot tie the receipt to this submission.
  const canChangeQuote = !isOwner && isAuthenticated && Boolean(userId) && !conflictReceipt && !receiptPending
    && !submittingResponse && !checkingResponse;
  const receiptsWithdrawn = receipts.length > 0 && receipts.every(row => row.status === 'withdrawn');

  function confirmationPanel(targetResponseId: string) {
    if (!confirmingAction || confirmingAction.id !== targetResponseId) return null;
    const copy = CONFIRMATION_COPY[confirmingAction.status];
    const action = confirmingAction.status;
    return (
      <div role="group" aria-label={copy.title} className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-gray-800">
        <p className="font-medium">{copy.title}</p>
        <p className="mt-1">{copy.body}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={responseActionId !== null}
            onClick={() => void handleResponseStatus(targetResponseId, action)}
            className="rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800 disabled:opacity-50"
          >
            {responseActionId === targetResponseId ? 'Saving…' : copy.confirm}
          </button>
          <button
            type="button"
            disabled={responseActionId !== null}
            onClick={() => setConfirmingAction(null)}
            className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 disabled:opacity-50"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-8">
      {/* Back link */}
      <a href={boardHref} className="text-sm text-[#3F51B5] hover:underline mb-6 inline-block">
        &larr; Back to requests
      </a>

      {/* Header */}
      <div className="mb-6">
        <div className="flex flex-wrap items-start gap-3 mb-3">
          <h1 className="min-w-0 flex-1 whitespace-normal wrap-anywhere text-2xl font-bold text-gray-900">{requestDisplayTitle(request.title, request.description, 'detail')}</h1>
          {request.is_sample === true && (
            <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 shrink-0">
              (SAMPLE)
            </span>
          )}
          {!(showPublicResponseStatus && isOpenForResponses) &&
            (request.status !== 'responses_received' || (!showPublicResponseCount && !showOwnerResponseList)) && (
            <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium shrink-0 ${statusCss}`}>
              {request.status.replace('_', ' ')}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm text-gray-500">
          <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${urgencyCss}`}>
            {requestUrgencyLabel(request.urgency)}
          </span>
          {priceRange && <span className="font-medium text-gray-700">{priceRange}</span>}
          {!priceRange && <span>Currency: {request.currency || 'USD'}</span>}
          <span>Posted {formatDate(request.created_at)}</span>
          {request.buyer_display_name && <span>by {request.buyer_display_name}</span>}
          {showPublicResponseCount && !staleZeroResponseCount && <span>{responseCount} response{responseCount !== 1 ? 's' : ''}</span>}
          {showPublicResponseStatus && <span className="font-medium text-gray-700">{publicResponseStatus}</span>}
        </div>
        {!isAuthenticated && hasResponseCount && responseCount > 0 && (
          <p className="mt-2 text-sm text-gray-600">Responses are visible to the requester and to the sellers who sent them.</p>
        )}
      </div>

      {responseSignInHref && hydrated && !isAuthenticated && (
        <section className="mb-6 rounded-xl border border-gray-200 p-6">
          <h2 className="mb-2 text-lg font-semibold text-gray-900">Sign in to see this response</h2>
          <p className="mb-4 text-gray-500">Use the account that received the email.</p>
          <Link
            href={responseSignInHref}
            className="inline-block rounded-lg bg-[#3F51B5] px-6 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0]"
          >
            Sign in
          </Link>
        </section>
      )}

      {/* Owner actions */}
      {isOwner && (
        <div className="flex gap-3 mb-6">
          {(request.status === 'draft' || request.status === 'open') && !editing && !publishing && !deleting && !updatingPublication && (
            <button
              type="button"
              onClick={startEditing}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Edit request
            </button>
          )}
          {request.status === 'draft' && !privatePublication && !editing && (
            <button
              onClick={handlePublish}
              disabled={publishing}
              className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-50"
            >
              {publishing ? 'Opening...' : 'Open request'}
            </button>
          )}
          {privatePublication ? (
            <button type="button" onClick={retryRead} disabled={publishing || updatingPublication || savingEdit || editing || deleting || renewing}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
              Refresh
            </button>
          ) : (
            <Link href={ownerRequestHref(request)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
              Refresh
            </Link>
          )}
          {!editing && (
            <button
              onClick={handleDelete}
              disabled={deleting || publishing || updatingPublication || renewing}
              className="rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              {deleting ? 'Deleting...' : 'Delete'}
            </button>
          )}
        </div>
      )}

      {isOwner && editing && (request.status === 'draft' || request.status === 'open') && (
        <form onSubmit={handleSaveEdit} className="rounded-xl border border-gray-200 p-6 mb-6 space-y-4" aria-label="Edit request">
          <p className="text-sm text-gray-600">Remove contact details from every public text field before saving.</p>
          <div>
            <label htmlFor="edit-request-title" className="block text-sm font-medium text-gray-700 mb-1">Title</label>
            <input id="edit-request-title" type="text" required minLength={5} maxLength={255} value={editTitle} onChange={(e) => setEditTitle(e.target.value)} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]" />
          </div>
          <div>
            <label htmlFor="edit-request-description" className="block text-sm font-medium text-gray-700 mb-1">Description</label>
            <textarea id="edit-request-description" required minLength={20} maxLength={10000} rows={5} value={editDescription} onChange={(e) => setEditDescription(e.target.value)} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]" />
          </div>
          <div>
            <label htmlFor="edit-request-categories" className="block text-sm font-medium text-gray-700 mb-1">Categories</label>
            <input
              id="edit-request-categories"
              type="text"
              value={editCategories}
              onChange={(e) => setEditCategories(e.target.value)}
              aria-describedby="edit-request-categories-hint"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
            />
            <p id="edit-request-categories-hint" className="mt-1 text-xs text-gray-600">
              {REQUEST_CATEGORY_HINT}
            </p>
          </div>
          <div>
            <label htmlFor="edit-request-formats" className="block text-sm font-medium text-gray-700 mb-1">Preferred Formats</label>
            <input id="edit-request-formats" type="text" value={editFormats} onChange={(e) => setEditFormats(e.target.value)} placeholder="e.g., CSV, JSON, Parquet" className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]" />
          </div>
          <div>
            <label htmlFor="edit-request-regulatory" className="block text-sm font-medium text-gray-700 mb-1">Regulatory Requirements</label>
            <input id="edit-request-regulatory" type="text" value={editRegulatory} onChange={(e) => setEditRegulatory(e.target.value)} placeholder="e.g., GDPR (comma-separated)" className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]" />
          </div>
          <div>
            <label htmlFor="edit-request-provenance" className="block text-sm font-medium text-gray-700 mb-1">Where the data must come from (optional)</label>
            <textarea id="edit-request-provenance" rows={3} value={editProvenance} onChange={(e) => setEditProvenance(e.target.value)} placeholder="Requirements for data origin, licensing, or compliance." className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]" />
          </div>
          {editError && <p role="alert" className="text-sm text-red-700">{editError}</p>}
          <div className="flex gap-3">
            <button type="submit" disabled={savingEdit} className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50">{savingEdit ? 'Saving...' : 'Save changes'}</button>
            <button type="button" disabled={savingEdit} onClick={() => { setEditing(false); setEditError(''); }} className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">Cancel</button>
          </div>
        </form>
      )}

      {gatedPublication && (
        <section className="rounded-xl border border-[#D8DDF4] bg-[#F7F8FE] p-5 mb-6 space-y-3" aria-labelledby="preparation-heading">
          <h2 id="preparation-heading" className="font-semibold text-gray-900">Prepare for publication</h2>
          {currentVersionIsPublic && (
            <p className="text-sm text-gray-700">The current version stays public while these changes are pending.</p>
          )}
          {preparationError && <p role="alert" className="text-sm text-red-700">{preparationError}</p>}
          {preparation?.status === 'preparing' && (
            <p role="status" className="text-sm text-gray-700">Your request is being checked. Refresh to see the result.</p>
          )}
          {preparation?.status === 'correction_required' && (
            <p role="status" className="text-sm text-gray-700">This version is private. Edit the request to clarify its wording or remove identifying details, then prepare it again.</p>
          )}
          {(!request.publication_preparation || (preparation?.status === 'preview_ready' && !preview)) && (
            <p role="status" className="text-sm text-gray-700">The preview is unavailable. Refresh to check the request status.</p>
          )}
          {!editing && preview && (
            <div lang={preview.presentation.language} className="space-y-3">
              <h3 className="font-medium text-gray-900">Preview for publication</h3>
              <dl className="space-y-2 text-sm text-gray-700">
                {preview.presentation.fields.map(({ label, value }, index) => (
                  <div key={index}>
                    <dt className="font-medium">{label}</dt>
                    <dd className="whitespace-pre-wrap">{value}</dd>
                  </div>
                ))}
                <div>
                  <dt className="font-medium">Public address after approval</dt>
                  <dd className="break-all">https://ai.market/requests/{preview.presentation.slug}</dd>
                </div>
              </dl>
              <p className="text-sm text-gray-700">By approving this exact version, you agree that it may appear on ai.market, in search engines, to AI agents, and in relevant seller alerts.</p>
              <button type="button" onClick={handleConfirmPublication} disabled={updatingPublication || publishing || deleting}
                className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                {updatingPublication ? 'Confirming…' : 'Approve this version'}
              </button>
            </div>
          )}
          {!editing && !preparationError && canPreparePreview && (
            <button type="button" onClick={handlePublish} disabled={publishing || updatingPublication || deleting}
              className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              {publishing ? 'Preparing…' : 'Prepare preview'}
            </button>
          )}
        </section>
      )}

      {isOwner && request.publication_decision && (!privatePublication || canWithdrawPublication) && (
        <section className="rounded-xl border border-[#D8DDF4] bg-[#F7F8FE] p-5 mb-6" aria-labelledby="publication-status-heading">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h2 id="publication-status-heading" className="font-semibold text-gray-900">
                Public visibility: {request.publication_decision === 'eligible' ? 'Public' : 'Private'}
              </h2>
              {!privatePublication && request.status !== 'closed' && (
                <p className="mt-1 text-sm text-gray-700">
                  {request.publication_next_action || 'No public action is available.'}
                </p>
              )}
              {!privatePublication && request.publication_reason && request.publication_reason !== 'eligible' && (
                <p className="mt-1 text-xs text-gray-500">
                  Reason: {request.publication_reason.replaceAll('_', ' ')}
                </p>
              )}
              <div className="mt-3 space-y-1 text-sm text-gray-700">
                <p>Last check outcome: {typeof request.publication_check_outcome === 'string' && Object.hasOwn(CHECK_OUTCOME_TEXT, request.publication_check_outcome)
                  ? CHECK_OUTCOME_TEXT[request.publication_check_outcome]
                  : request.publication_check_outcome == null ? 'Not checked yet.' : 'Unknown.'}</p>
                <p>Last check: {lastCheckTime
                  ? <time dateTime={lastCheckTime.iso}>{lastCheckTime.label}</time>
                  : request.publication_checked_at == null ? 'Not checked yet.' : 'Unknown.'}</p>
                <p>{retryDescription(request)} {nextCheckTime && (
                  <>Next check: <time dateTime={nextCheckTime.iso}>{nextCheckTime.label}</time>. This schedule does not confirm a check ran.</>
                )}</p>
              </div>
            </div>
            {request.publication_reason === 'automated_check_unavailable' && (
              <span className="inline-flex w-fit rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800">
                Automatic check pending
              </span>
            )}
          </div>

          {canConfirmPublication && !editing && (
            <div className="mt-4 border-t border-[#D8DDF4] pt-4">
              <p className="mb-3 text-sm text-gray-700">
                By making this request public, you agree that the request details shown on this page may appear on ai.market, in search engines, to AI agents, and in relevant seller alerts. Your full account profile is not included; your existing public buyer name may appear. Do not put contact details in the request text.
              </p>
              <button
                type="button"
                onClick={handleConfirmPublication}
                disabled={updatingPublication}
                className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50"
              >
                {updatingPublication ? 'Updating...' : 'Make this request public'}
              </button>
            </div>
          )}

          {canWithdrawPublication && !editing && (
            <div className="mt-4 border-t border-[#D8DDF4] pt-4">
              <p className="mb-3 text-sm text-gray-700">
                You can remove this request from public discovery without deleting your work.
              </p>
              <button
                type="button"
                onClick={handleWithdrawPublication}
                disabled={updatingPublication || publishing || savingEdit || deleting || renewing}
                className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                {updatingPublication ? 'Updating...' : 'Make this request private'}
              </button>
            </div>
          )}
        </section>
      )}

      {/* Description */}
      <div className="rounded-xl border border-gray-200 p-6 mb-6">
        <h2 className="text-sm font-semibold text-gray-700 uppercase tracking-wide mb-3">{privatePublication ? 'Your request' : 'Request'}</h2>
        <p className="text-gray-800 whitespace-pre-wrap">{request.description}</p>
      </div>

      {/* Details */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-6">
        {request.categories.length > 0 && (
          <div className="rounded-xl border border-gray-200 p-4">
            <h3 className="text-xs font-semibold text-gray-500 uppercase mb-2">Categories</h3>
            <div className="flex flex-wrap gap-1.5">
              {request.categories.map((cat) => (
                <span key={cat} className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-700">
                  {cat}
                </span>
              ))}
            </div>
          </div>
        )}
        {request.format_preferences?.length > 0 && (
          <div className="rounded-xl border border-gray-200 p-4">
            <h3 className="text-xs font-semibold text-gray-500 uppercase mb-2">Preferred Formats</h3>
            <p className="text-sm text-gray-800">{request.format_preferences.join(', ')}</p>
          </div>
        )}
        {request.regulatory_requirements && request.regulatory_requirements.length > 0 && (
          <div className="rounded-xl border border-gray-200 p-4 sm:col-span-2">
            <h3 className="text-xs font-semibold text-gray-500 uppercase mb-2">Regulatory Requirements</h3>
            <p className="text-sm text-gray-800">{request.regulatory_requirements.join(', ')}</p>
          </div>
        )}
        {request.provenance_requirements && (
          <div className="rounded-xl border border-gray-200 p-4 sm:col-span-2">
            <h3 className="text-xs font-semibold text-gray-500 uppercase mb-2">Where the data must come from</h3>
            <p className="text-sm text-gray-800 whitespace-pre-wrap">{request.provenance_requirements}</p>
          </div>
        )}
      </div>

      {isOwner && request.status === 'expired' && (
        <button type="button" onClick={handleRenew} disabled={renewing || deleting || updatingPublication}
          className="mb-4 rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50">
          {renewing ? 'Renewing…' : 'Renew request'}
        </button>
      )}
      {isOwner && request.status === 'closed' && (
        <p className="mb-4 text-sm text-gray-700">
          Still need data? <Link href="/requests/new" className="text-[#3F51B5] underline">Post a new request</Link>.
        </p>
      )}
      <RequestConversation
        requestId={request.id}
        requestStatus={request.status}
        buyerReplyCount={isOwner && buyerResponsesLoaded ? responses.length : undefined}
        quoteRevision={quoteRevision}
        navigationRevision={conversationNavigation}
        onSelectionSettled={onConversationSelectionSettled}
        responseSummaries={ownerResponseSummaries}
      />

      {/* Owner: Responses list */}
      {showOwnerResponseList && (
        <div className="mb-6">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">{responses.length} response{responses.length !== 1 ? 's' : ''}</h2>
          {responseActionError && (
            <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {responseActionError}
            </p>
          )}
          <div className="space-y-4">
            {responses.map((resp) => (
              <div key={resp.id} className="rounded-xl border border-gray-200 p-4">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-gray-500">{formatDate(resp.created_at)}</span>
                  <span className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-0.5 text-xs font-medium text-gray-600">
                    {responseStatusLabel(resp.status)}
                  </span>
                </div>
                <p className="text-sm text-gray-800 whitespace-pre-wrap mb-2">{resp.proposal}</p>
                <a href={conversationHref(search, resp.id)} onClick={event => activateConversation(event, resp.id)} onAuxClick={event => activateConversation(event, resp.id)} className="text-sm text-[#3F51B5] underline focus:ring-2 focus:ring-[#3F51B5]">Open private conversation for this response</a>
                <div className="flex gap-4 text-xs text-gray-500">
                  {resp.proposed_price != null && (
                    <span>Price: <span className="font-medium text-gray-700">${resp.proposed_price.toLocaleString()}</span></span>
                  )}
                  {(resp.proposed_timeline ?? resp.timeline) && <span>Timeline: {resp.proposed_timeline ?? resp.timeline}</span>}
                </div>
                {resp.status === 'submitted' && (
                  <div className="mt-3">
                    <button
                      type="button"
                      disabled={responseActionId !== null}
                      onClick={() => void handleResponseStatus(resp.id, 'under_review')}
                      className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                      {responseActionId === resp.id ? 'Saving…' : 'Mark under review'}
                    </button>
                    <p className="mt-1 text-xs text-gray-500">To accept or reject this quote, mark it under review first. The supplier then can no longer edit or withdraw it.</p>
                  </div>
                )}
                {resp.status === 'under_review' && (confirmingAction?.id === resp.id && (confirmingAction.status !== 'accepted' || canAcceptQuotes) ? confirmationPanel(resp.id) : (
                  <div className="mt-3">
                    <div className="flex flex-wrap gap-2">
                      {canAcceptQuotes && (
                        <button
                          type="button"
                          disabled={responseActionId !== null}
                          onClick={() => setConfirmingAction({ id: resp.id, status: 'accepted' })}
                          className="rounded-lg bg-green-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-800 disabled:opacity-50"
                        >
                          Accept quote
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={responseActionId !== null}
                        onClick={() => setConfirmingAction({ id: resp.id, status: 'rejected' })}
                        className="rounded-lg border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                      >
                        Reject quote
                      </button>
                    </div>
                    {!canAcceptQuotes && <p className="mt-1 text-xs text-gray-500">{acceptUnavailableNote(request.status)}</p>}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {showReceipt && (
        <div role="status" className={conflictReceipt ? 'mb-6 rounded-xl border border-gray-200 p-6' : 'mb-6 rounded-xl border border-green-200 bg-green-50 p-6'}>
          <h2 className="text-lg font-semibold">{conflictReceipt ? 'Existing saved quote' : 'Quote recorded'}</h2>
          {responseActionError && (
            <p role="alert" className="mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {responseActionError}
            </p>
          )}
          {receipts.map((response) => (
            <div key={response.id} className="mt-3 text-sm">
              <p>Response ID: {response.id} · Status: {responseStatusLabel(response.status)}</p>
              {canChangeQuote && editingResponseId === response.id && response.status === 'submitted' && !blockedResponses[response.id] ? (
                <div className="mt-2 space-y-2 rounded-lg border border-gray-200 bg-white p-3">
                  <label className="block text-xs font-medium text-gray-700">
                    Proposal
                    <textarea
                      value={editResponseProposal}
                      onChange={e => setEditResponseProposal(e.target.value)}
                      rows={3}
                      className="mt-1 block w-full rounded border border-gray-300 p-2 text-sm"
                    />
                  </label>
                  <p className="text-xs text-gray-500">{PROPOSAL_LENGTH_GUIDANCE}</p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <label className="block text-xs font-medium text-gray-700">
                      Proposed Price (USD)
                      <input
                        type="text"
                        inputMode="decimal"
                        value={editResponsePrice}
                        onChange={e => setEditResponsePrice(e.target.value)}
                        className="mt-1 block w-full rounded border border-gray-300 p-2 text-sm"
                      />
                    </label>
                    <label className="block text-xs font-medium text-gray-700">
                      Timeline
                      <input
                        type="text"
                        value={editResponseTimeline}
                        onChange={e => setEditResponseTimeline(e.target.value)}
                        className="mt-1 block w-full rounded border border-gray-300 p-2 text-sm"
                      />
                    </label>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={responseActionId !== null || !editResponseProposal.trim()}
                      onClick={() => void handleSaveEditResponse(response)}
                      className="rounded-lg bg-[#3F51B5] px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    >
                      {responseActionId === response.id ? 'Saving…' : 'Save changes'}
                    </button>
                    <button
                      type="button"
                      disabled={responseActionId !== null}
                      onClick={() => { setEditingResponseId(null); setResponseActionError(''); }}
                      className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-medium text-gray-700"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="whitespace-pre-wrap">{response.proposal}</p>
                  {response.proposed_price != null && <p>Price: ${response.proposed_price.toLocaleString()}</p>}
                  {(response.proposed_timeline ?? response.timeline) && <p>Timeline: {response.proposed_timeline ?? response.timeline}</p>}
                  {SELLER_STATUS_NOTES[response.status] && <p className="mt-2">{SELLER_STATUS_NOTES[response.status]}</p>}
                  {blockedResponses[response.id] ? (
                    <p className="mt-2 text-amber-900">
                      {blockedResponses[response.id]}{' '}
                      <Link href="/dashboard" className="text-[#3F51B5] underline">Open dashboard</Link>
                    </p>
                  ) : canChangeQuote && response.status === 'submitted' && (confirmingAction?.id === response.id ? confirmationPanel(response.id) : (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={responseActionId !== null}
                        onClick={() => handleStartEditResponse(response)}
                        className="rounded-lg border border-gray-300 bg-white px-3 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                      >
                        Edit quote
                      </button>
                      <button
                        type="button"
                        disabled={responseActionId !== null}
                        onClick={() => setConfirmingAction({ id: response.id, status: 'withdrawn' })}
                        className="rounded-lg border border-red-300 bg-white px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                      >
                        Withdraw quote
                      </button>
                    </div>
                  ))}
                </>
              )}
            </div>
          ))}
          {(conflictReceipt || receiptPending || !receiptsWithdrawn) && <p className="mt-3 text-sm">{conflictReceipt ? 'The service could not verify that this quote matches your submission. Your draft is preserved.'
            : receiptPending ? 'The submitted quote is saved. Local draft recovery still needs to record the receipt.'
            : existingSavedQuote && (proposal || proposedPrice || timeline)
            ? 'A saved quote already exists for this request. Your draft is preserved and remains unsent.'
            : proposal || proposedPrice || timeline
            ? 'The submitted quote is saved. Any edits in the form are unsent.'
            : 'Your nonbinding quote is saved. No further submission is needed.'}</p>}
          {receiptPending && (
            <button type="button" onClick={retryResponseReceipt} disabled={checkingResponse || submittingResponse} className="mt-2 text-sm underline">
              Retry saving receipt
            </button>
          )}
          {checkpointConfirmed && receipts.length === 0 && canCheckResponse && (
            <button type="button" onClick={checkSavedResponse} disabled={checkingResponse} className="mt-2 text-sm underline">
              {checkingResponse ? 'Checking saved quotes…' : 'Check saved quotes'}
            </button>
          )}
        </div>
      )}

      {!isOwner && responseRefusal && isOpenForResponses && (
        <p role="status" className="mb-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          {responseRefusal}
        </p>
      )}

      {!isOwner && checkpointError && (
        <p role="status" className="mb-4 text-sm text-amber-900">
          {showSuspendedSuccess && 'The submitted quote is saved. '}{checkpointError}
        </p>
      )}
      {!isOwner && checkpointReady && !responseDraft.open && isOpenForResponses && !showReceipt
        && (isAuthenticated || (request.slug && !responseRefusal)) && (
        <button type="button" onClick={() => updateResponseDraft(emptyRespondDraft(true))}
          className="mb-4 rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white">
          Respond
        </button>
      )}
      {!isOwner && (needsCheckpoint
        ? checkpointReady && responseDraft.open && (!existingSavedQuote || Boolean(proposal || proposedPrice || timeline))
          && (isAuthenticated || Boolean(request.slug))
        : isAuthenticated && (isOpenForResponses || responseError)) && (
        <div className="rounded-xl border border-gray-200 p-6">
          <h2 className="text-lg font-semibold text-gray-900 mb-4">Respond to Request</h2>
          {checkpointReady && isAuthenticated && isOpenForResponses && !responseRefusal && !showReceipt && readiness.status !== 'ready' && (
            <div className="mb-4 text-sm text-gray-700">
              <p role="status">{readiness.status === 'setup' ? 'Complete basic seller setup to send a quote.'
                : readiness.status === 'suspended' ? 'Seller access is suspended. Your draft is preserved.'
                : readiness.status === 'unavailable' ? 'Seller readiness could not be checked. Your draft is preserved.'
                : 'Checking seller readiness…'}</p>
              {readiness.status === 'setup' && setup && (
                <button type="button" onClick={openSellerSetup} disabled={checkingResponse || submittingResponse} className="mt-2 text-[#3F51B5] underline disabled:opacity-50">Open seller setup</button>
              )}
              {readiness.status === 'unavailable' && (
                <button type="button" onClick={readiness.refresh} className="mt-2 text-[#3F51B5] underline">Check seller readiness again</button>
              )}
              {setupNavigationError && readiness.status === 'setup' && <p role="alert">Seller setup return is unavailable. Your draft is preserved.</p>}
            </div>
          )}
          {(responseError || listStatus === 'failed') && (
            <div role="alert" className="mb-4 text-sm text-red-700">
              <p>{responseError || 'Saved quotes could not be loaded. Check saved quotes before submitting.'}</p>
              {editedUnconfirmedDraft && ownResponses.length === 0 && (
                <button type="button" onClick={() => updateResponseDraft(attempt.draft)} disabled={checkingResponse || submittingResponse} className="mr-4 mt-2 underline">
                  Restore original values
                </button>
              )}
              {attempt && ownResponses.length > 0 && !conflictReceipt && <p>A saved quote already exists for this request.</p>}
              {canCheckResponse && !(checkpointConfirmed && receipts.length === 0) && (
                <button type="button" onClick={checkSavedResponse} disabled={checkingResponse || submittingResponse} className="mt-2 underline">
                  {checkingResponse ? 'Checking saved quotes…' : 'Check saved quotes'}
                </button>
              )}
            </div>
          )}
          <form onSubmit={handleSubmitResponse} autoComplete="off" className="space-y-4">
            <div>
              <label htmlFor="proposal" className="block text-sm font-medium text-gray-700 mb-1">
                Proposal
              </label>
              <textarea
                id="proposal"
                aria-describedby="proposal-length"
                required
                rows={4}
                value={proposal}
                onChange={(e) => editResponseDraft('proposal', e.target.value)}
                placeholder="Describe the data you can provide and how it meets the request."
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
              />
              <p id="proposal-length" className="mt-1 text-xs text-gray-500">{PROPOSAL_LENGTH_GUIDANCE}</p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="resPrice" className="block text-sm font-medium text-gray-700 mb-1">
                  Proposed Price (USD)
                </label>
                <input
                  id="resPrice"
                  type="text"
                  inputMode="decimal"
                  value={proposedPrice}
                  onChange={(e) => editResponseDraft('proposedPrice', e.target.value)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
                />
              </div>
              <div>
                <label htmlFor="resTimeline" className="block text-sm font-medium text-gray-700 mb-1">
                  Timeline
                </label>
                <input
                  id="resTimeline"
                  aria-describedby="timeline-length"
                  type="text"
                  value={timeline}
                  onChange={(e) => editResponseDraft('timeline', e.target.value)}
                  placeholder="e.g., 2 weeks"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3F51B5]"
                />
                <p id="timeline-length" className="mt-1 text-xs text-gray-500">{TIMELINE_LENGTH_GUIDANCE}</p>
              </div>
            </div>
            {isAuthenticated && <button
              type="submit"
              disabled={Boolean(blocksResponse) || submittingResponse || checkingResponse}
              className="rounded-lg bg-[#3F51B5] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submittingResponse ? 'Submitting...' : 'Submit Response'}
            </button>}
          </form>
        </div>
      )}

      {/* Not logged in CTA */}
      {!isAuthenticated && request.slug && isOpenForResponses && (
        <div className="rounded-xl border border-gray-200 p-6 text-center">
          <p className="text-gray-600 mb-4">Have the data this buyer needs?</p>
          {responseRefusal ? (
            <button type="button" disabled className="rounded-lg bg-[#3F51B5] px-6 py-2.5 text-sm font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed">
              Log in to Respond
            </button>
          ) : (
            <Link
              href={responseSignInHref ?? `/login?redirect=${encodeURIComponent(`/requests/${needsCheckpoint ? request.id : request.slug}`)}`}
              className="rounded-lg bg-[#3F51B5] px-6 py-2.5 text-sm font-medium text-white hover:bg-[#3545a0]"
            >
              Log in to Respond
            </Link>
          )}
        </div>
      )}
    </div>
  );
}
