'use client';

import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { connectionName, partitionConnections } from '@/components/seller-workspace/connectionList';
import { WorkspaceOverview, type WorkspaceView } from '@/components/seller-workspace/WorkspaceOverview';
import { WorkspaceData } from '@/components/seller-workspace/WorkspaceData';
import SavedWorkspaceData from '@/components/seller-workspace/SavedWorkspaceData';
import SellerReview from '@/components/seller-workspace/SellerReview';
import SellerListingRemoval from '@/components/seller-workspace/SellerListingRemoval';
import {authSessionOwner, isAuthSessionOwner} from '@/lib/auth-session-owner';
import {authSessionIdentity, useAuthStore} from '@/store/auth';
import SellerPublications from '@/components/seller-workspace/SellerPublications';
import ConnectionScopeChoice from '@/components/seller-workspace/ConnectionScopeChoice';
import {connectorRegions, hasStorageConnectors, disclosureVersion, providerNames, type StorageConnector} from '@/lib/workspaceStorage';
import ConnectorForm from '@/components/seller-workspace/ConnectorForm';
import R2ConnectionForm from '@/components/seller-workspace/R2ConnectionForm';
import { StorageProviders } from '@/components/seller-workspace/StorageProviders';
import SellerListingEditor from '@/components/seller-workspace/SellerListingEditor';
import SampleAmendmentEditor from '@/components/seller-workspace/SampleAmendmentEditor';
import SavedListingEditor from '@/components/seller-workspace/SavedListingEditor';
import VectoraizImport from '@/components/seller-workspace/VectoraizImport';
import {LIVE_SAMPLE_UNCHANGED_MESSAGE, SAMPLE_AMENDMENTS_DISABLED_MESSAGE, SAMPLE_DRAFT_COPY_REMOVED_MESSAGE} from '@/lib/listing-action-error';
import {SellerListingDraftProvider} from '@/components/seller-workspace/SellerListingDraftStore';
import { GuidedListingFlow, StepNext } from '@/components/seller-workspace/GuidedListingFlow';
import SavedLicenseStep from '@/components/seller-workspace/SavedLicenseStep';
import GuidedPublishStep from '@/components/seller-workspace/GuidedPublishStep';
import { WorkspaceConfirmation, WorkspacePanel } from '@/components/seller-workspace/WorkspacePanel';
import { createListingAssistant } from '@/api/sellerListingAssistant';
import { denySellerWorkspaceCrashAccess } from '@/lib/seller-workspace-crash-access';
import { WORKSPACE_VIEW_PARAM } from '@/lib/seller-terms-refusal';
import {
  type AWSAuthorization,
  type ConnectionVerifyRequest,
  type SellerWorkspaceConnection,
  type SellerWorkspaceCapabilities,
  DEFAULT_SAMPLE_LIMITS,
  SellerWorkspaceApiError,
  createIdempotencyKey,
  createSellerWorkspaceConnection,
  disconnectSellerWorkspaceConnection,
  getSellerWorkspaceAuthorization,
  getSellerWorkspaceCapabilities,
  isAWSConnectionAvailable,
  isStorageDiscoveryAvailable,
  isR2ConnectionAvailable,
  listSellerWorkspaceConnections,
  rotateSellerWorkspaceConnection,
  verifySellerWorkspaceConnection,
} from '@/api/sellerWorkspace';

type PageState = 'loading' | 'ready' | 'unavailable' | 'gated' | 'error';

type AuthorizationSession = {
  connectionId: string;
  authorization: AWSAuthorization;
  expiresAtMonotonic: number;
};

const MAX_DEADLINE_TIMEOUT_MS = 2_147_483_647;

const monotonicNow = () => globalThis.performance?.now?.() ?? Number.POSITIVE_INFINITY;

const sessionFromResponse = (
  connectionId: string,
  authorization: AWSAuthorization,
  requestStartedAt: number
): AuthorizationSession => {
  const ttlSeconds = Number.isFinite(authorization.expires_in_seconds)
    ? Math.max(0, authorization.expires_in_seconds)
    : 0;
  return {
    connectionId,
    authorization,
    // The server computes the remaining lifetime after this request started.
    // Starting its monotonic countdown at request start is conservative by the
    // full request duration and does not trust the browser wall clock.
    expiresAtMonotonic: requestStartedAt + ttlSeconds * 1000,
  };
};

const EMPTY_SCOPE: ConnectionVerifyRequest = {
  role_arn: '',
  bucket: '',
  prefix: '',
  region: '',
};

const STATUS_PRESENTATION: Record<
  SellerWorkspaceConnection['status'],
  { label: string; classes: string }
> = {
  pending_authorization: { label: 'Pending setup', classes: 'bg-amber-100 text-amber-800' },
  verified: { label: 'Verified', classes: 'bg-green-100 text-green-800' },
  disabled: { label: 'Disabled', classes: 'bg-gray-100 text-gray-700' },
  revoked: { label: 'Disconnected', classes: 'bg-gray-100 text-gray-700' },
  error: { label: 'Action needed', classes: 'bg-red-100 text-red-800' },
  expired: { label: 'Expired', classes: 'bg-gray-100 text-gray-700' },
};

function errorCode(error: unknown) {
  return error instanceof SellerWorkspaceApiError ? error.code : 'unknown';
}

function safeActionMessage(error: unknown): string {
  switch (errorCode(error)) {
    case 'two_factor_required':
      return 'Complete the sign-in security step in seller setup before connecting cloud storage. Refresh seller setup if you already completed it.';
    case 'authorization_expired':
      return 'This setup has expired and cannot be verified. Create a new connection.';
    case 'invalid_scope':
      return 'Enter a valid role ARN, bucket and AWS region, then choose a folder or confirm access to the whole bucket.';
    case 'verification_failed':
      return 'AWS could not verify this connection. Check the trust policy and scope, then try again.';
    case 'verification_outcome_unknown':
      return 'AWS did not return a definitive result. Try the same action again.';
    case 'rate_limited':
      return 'Too many requests. Wait a moment, then try again.';
    case 'conflict':
      return 'The connection changed before this action completed. Refresh and try again.';
    case 'not_found':
      return 'This connection is no longer available. Refresh the workspace.';
    default:
      return 'The action could not be completed. Try again.';
  }
}

function formatDate(value: string | null): string {
  if (!value) return 'No date recorded';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'No date recorded';
  return new Intl.DateTimeFormat('en', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function connectionScopeLabel(connection: SellerWorkspaceConnection) {
  if (connection.status !== 'verified' && !connection.prefix && connection.scope !== 'whole_bucket') {
    return 'Setup in progress';
  }
  return connection.scope === 'whole_bucket' ? 'Whole bucket' : connection.prefix ?? '';
}

function CopyValue({
  label,
  value,
  multiline = false,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  multiline?: boolean;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="rounded-lg border border-gray-200 bg-gray-50 p-4">
      <div className="flex items-center justify-between gap-4">
        <h3 className="text-sm font-medium text-gray-900">{label}</h3>
        <button
          type="button"
          onClick={onCopy}
          className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-[#3F51B5] focus:ring-offset-2"
          aria-label={`Copy ${label}`}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      {multiline ? (
        <pre className="mt-3 max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs text-gray-800">
          {value}
        </pre>
      ) : (
        <code className="mt-3 block break-all text-sm text-gray-800">{value}</code>
      )}
    </div>
  );
}

export default function SellerWorkspacePage() {
  const sessionIdentity = useAuthStore(authSessionIdentity);
  const listingAssistant = useMemo(() => createListingAssistant(), []);
  const [pageState, setPageState] = useState<PageState>('loading');
  const [capabilities, setCapabilities] = useState<SellerWorkspaceCapabilities | null>(null);
  const [view, setView] = useState<WorkspaceView>('storage');
  const [sampleDraftId, setSampleDraftId] = useState<string>();
  const [returnListingId, setReturnListingId] = useState<string>();
  const [sampleNotice, setSampleNotice] = useState<'published' | 'disabled' | 'disabled-after-removal'>();
  useEffect(() => {
    const readLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const id = params.get('draft_id');
      setSampleDraftId(id && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id : undefined);
      if (id) setView('manage');
      else if (params.get(WORKSPACE_VIEW_PARAM) === 'publish') {
        // Return from the seller Terms page to the publish step; drop the one-time marker.
        setView('publish');
        const url = new URL(window.location.href);
        url.searchParams.delete(WORKSPACE_VIEW_PARAM);
        window.history.replaceState(window.history.state, '', url);
      }
    };
    readLocation();
    window.addEventListener('popstate', readLocation);
    return () => window.removeEventListener('popstate', readLocation);
  }, []);

  const setAmendmentLocation = (draftId?: string) => {
    const url = new URL(window.location.href);
    if (draftId) url.searchParams.set('draft_id', draftId);
    else url.searchParams.delete('draft_id');
    if (draftId) window.history.pushState(null, '', url);
    else window.history.replaceState(null, '', url);
    setSampleDraftId(draftId);
  };

  const returnFromAmendment = (listingId?: string, published = false) => {
    setAmendmentLocation();
    setView('manage');
    setReturnListingId(listingId);
    setPublicationsRefresh(value => value + 1);
    setOwnerListingsRefresh(value => value + 1);
    setSampleNotice(published ? 'published' : undefined);
  };

  const sampleCapabilitiesRead = useRef(0);
  const refreshSampleCapabilities = useCallback(async () => {
    const revision = ++sampleCapabilitiesRead.current;
    const owner = authSessionOwner();
    try {
      const current = await getSellerWorkspaceCapabilities();
      if (mountedRef.current && revision === sampleCapabilitiesRead.current && isAuthSessionOwner(owner)) setCapabilities(current);
    } catch {
      if (mountedRef.current && revision === sampleCapabilitiesRead.current && isAuthSessionOwner(owner))
        setCapabilities(current => current ? {...current, license_ai_evaluation_only: false} : current);
    }
  }, []);
  const hideSampleAmendments = (draftCopyRemoved = false) => {
    if (sampleDraftId) returnFromAmendment();
    setSampleNotice(draftCopyRemoved ? 'disabled-after-removal' : 'disabled');
    setCapabilities(current => current ? {...current, sample_amendments: null} : current);
    void refreshSampleCapabilities();
  };
  const [keyForm, setKeyForm] = useState<{ visit: number; connection: SellerWorkspaceConnection | null; provider: StorageConnector | 'r2' }>();
  const keyVisit = useRef(0);
  const setKeyTarget = (connection: SellerWorkspaceConnection | null | undefined, provider: StorageConnector | 'r2' = 'r2') => {
    if (connection === undefined) {
      setKeyForm(undefined);
      return;
    }
    const next = { visit: ++keyVisit.current, connection, provider };
    // Re-clicking the active target preserves its draft and in-flight submission.
    setKeyForm(current => current && current.provider === provider && current.connection?.id === connection?.id ? current : next);
  };
  const [connections, setConnections] = useState<SellerWorkspaceConnection[]>([]);
  const connectionRead = useRef(0);
  const refreshConnections = useCallback(async (signal: AbortSignal) => {
    const revision = ++connectionRead.current;
    const owner = authSessionOwner();
    const listed = await listSellerWorkspaceConnections(signal);
    signal.throwIfAborted();
    if (!isAuthSessionOwner(owner) || authSessionIdentity(useAuthStore.getState()) !== sessionIdentity) {
      throw new Error('SESSION_CHANGED');
    }
    if (revision !== connectionRead.current) throw new Error('SOURCE_CONNECTION_CHANGED');
    setConnections(listed);
    return listed;
  }, [sessionIdentity]);
  const hasConnectors = hasStorageConnectors(capabilities);
  const availableConnections = useMemo(() => connections.filter(item => item.provider === 'aws' || item.provider === 'r2' ||
    connectorRegions(capabilities, item.provider).includes(item.region ?? '')), [capabilities, connections]);
  const browsable = useMemo(() => availableConnections.filter(({provider}) => {
    if (provider === 'aws' || provider === 'r2') return true;
    const stage = capabilities?.providers[provider]?.discovery;
    return stage?.enabled === true && stage.status === 'available';
  }), [availableConnections, capabilities]);
  const target = connections.find(connection => connection.id === keyForm?.connection?.id) ?? keyForm?.connection;
  const [previousExpanded, setPreviousExpanded] = useState(false);
  // Owners can disconnect a saved connection even after its provider or region is withdrawn.
  const { current: currentConnections, previous: previousConnections, groups: previousGroups } = partitionConnections(connections);
  const availableCurrent = currentConnections.filter(item => availableConnections.some(saved => saved.id === item.id));
  const [authorizationSession, setAuthorizationSession] =
    useState<AuthorizationSession | null>(null);
  const authorizationRef = useRef<AuthorizationSession | null>(null);
  const setupHeadingRef = useRef<HTMLHeadingElement>(null);
  const mountedRef = useRef(true);
  const mutationKeysRef = useRef(new Map<string, { fingerprint: string; key: string }>());
  const [scope, setScope] = useState<ConnectionVerifyRequest>(EMPTY_SCOPE);
  const [wholeBucketConfirmed, setWholeBucketConfirmed] = useState(false);
  const wholeBucket = scope.scope === 'whole_bucket' && !!capabilities?.whole_bucket_confirmation;
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [disconnectConfirmation, setDisconnectConfirmation] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [ownerListingsRefresh, setOwnerListingsRefresh] = useState(0);
  const [publicationsRefresh, setPublicationsRefresh] = useState(0);

  const clearSensitive = useCallback(() => {
    authorizationRef.current = null;
    setAuthorizationSession(null);
    setCopiedField(null);
    setScope(EMPTY_SCOPE);
    setWholeBucketConfirmed(false);
  }, []);

  const gateForActiveSeller = useCallback(() => {
    if (!mountedRef.current) return;
    denySellerWorkspaceCrashAccess();
    setPageState('gated');
  }, []);

  const showAuthorization = useCallback((session: AuthorizationSession | null) => {
    if (!mountedRef.current) return;
    authorizationRef.current = session;
    setAuthorizationSession(session);
    setCopiedField(null);
  }, []);

  useEffect(() => {
    if (authorizationSession) setupHeadingRef.current?.focus();
  }, [authorizationSession]);

  useEffect(() => {
    if (!authorizationSession) return;

    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const expiresAt = authorizationSession.expiresAtMonotonic;

    const clearAtDeadline = () => {
      if (deadlineTimer !== undefined) {
        clearTimeout(deadlineTimer);
        deadlineTimer = undefined;
      }
      const remaining = expiresAt - monotonicNow();
      if (!Number.isFinite(remaining) || remaining <= 0) {
        clearSensitive();
        return;
      }
      deadlineTimer = setTimeout(clearAtDeadline, Math.min(remaining, MAX_DEADLINE_TIMEOUT_MS));
    };

    clearAtDeadline();
    document.addEventListener('visibilitychange', clearAtDeadline);
    window.addEventListener('focus', clearAtDeadline);
    return () => {
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      document.removeEventListener('visibilitychange', clearAtDeadline);
      window.removeEventListener('focus', clearAtDeadline);
    };
  }, [authorizationSession, clearSensitive]);

  useEffect(() => {
    let cancelled = false;
    mountedRef.current = true;
    clearSensitive();
    setConnections([]);
    setCapabilities(null);
    setActionError(null);
    setPageState('loading');

    async function load() {
      try {
        const capabilities = await getSellerWorkspaceCapabilities();
        if (cancelled) return;
        setCapabilities(capabilities);
        const canConnect = isAWSConnectionAvailable(capabilities) || isR2ConnectionAvailable(capabilities) || hasStorageConnectors(capabilities);
        const canSaveDraft = capabilities.master.enabled && capabilities.drafts?.enabled && capabilities.drafts.status === 'available';
        const canUseAllai = capabilities.master.enabled && capabilities.listing_assistant?.enabled && capabilities.listing_assistant.status === 'available';
        if (!canConnect && !canSaveDraft && !canUseAllai) {
          setPageState('unavailable');
          return;
        }

        const listed = canConnect ? await listSellerWorkspaceConnections() : [];
        if (!cancelled) {
          setConnections(listed);
          setPageState('ready');
        }
      } catch (error) {
        if (cancelled) return;
        const code = errorCode(error);
        if (code === 'active_seller_required') gateForActiveSeller();
        else if (code === 'unavailable') setPageState('unavailable');
        else setPageState('error');
      }
    }

    load();
    return () => {
      cancelled = true;
      mountedRef.current = false;
      authorizationRef.current = null;
      mutationKeysRef.current.clear();
    };
  }, [clearSensitive, gateForActiveSeller, retryKey]);

  useEffect(() => {
    if (pageState !== 'ready') return;
    const controller = new AbortController();
    const onFocus = () => {
      void refreshSampleCapabilities();
      if (sampleDraftId) void refreshConnections(controller.signal).catch(() => {
        // Verification rereads the inventory before it can reopen the editor.
      });
    };
    window.addEventListener('focus', onFocus);
    return () => {
      controller.abort();
      window.removeEventListener('focus', onFocus);
    };
  }, [pageState, sampleDraftId, refreshConnections, refreshSampleCapabilities]);

  const trustPolicyJSON = useMemo(
    () =>
      authorizationSession
        ? JSON.stringify(authorizationSession.authorization.trust_policy, null, 2)
        : '',
    [authorizationSession]
  );

  const keyFor = (operation: string, fingerprint = operation) => {
    const existing = mutationKeysRef.current.get(operation);
    if (existing?.fingerprint === fingerprint) return existing.key;
    const created = createIdempotencyKey(operation);
    mutationKeysRef.current.set(operation, { fingerprint, key: created });
    return created;
  };

  const clearKey = (operation: string) => {
    mutationKeysRef.current.delete(operation);
  };

  const updateConnection = (connection: SellerWorkspaceConnection) => {
    setConnections((current) => {
      const exists = current.some(({ id }) => id === connection.id);
      return exists
        ? current.map((item) => (item.id === connection.id ? connection : item))
        : [connection, ...current];
    });
  };

  const closeForCapabilityError = (error: unknown) => {
    const code = errorCode(error);
    if (code === 'active_seller_required') {
      clearSensitive();
      gateForActiveSeller();
      return true;
    }
    if (code === 'unavailable') {
      clearSensitive();
      setPageState('unavailable');
      return true;
    }
    return false;
  };

  const markExpired = (connectionId: string) => {
    setConnections((current) =>
      current.map((connection) =>
        connection.id === connectionId
          ? { ...connection, status: 'expired', expired_at: new Date().toISOString() }
          : connection
      )
    );
  };

  const handleCreate = async () => {
    if (keyForm && keyForm.provider !== 'r2') setKeyTarget(undefined);
    const pending = partitionConnections(connections).current.find(connection => connection.provider === 'aws' && connection.status === 'pending_authorization');
    if (pending) return handleOpenAuthorization(pending);
    const operation = 'create-connection';
    setBusyAction(operation);
    setActionError(null);
    clearSensitive();
    const requestStartedAt = monotonicNow();
    try {
      const result = await createSellerWorkspaceConnection(keyFor(operation));
      clearKey(operation);
      updateConnection(result.connection);
      if (result.authorization) {
        showAuthorization(
          sessionFromResponse(result.connection.id, result.authorization, requestStartedAt)
        );
      } else {
        setActionError('Setup values are unavailable. Open the connection to try again.');
      }
    } catch (error) {
      if (!closeForCapabilityError(error)) setActionError(safeActionMessage(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenAuthorization = async (connection: SellerWorkspaceConnection) => {
    const operation = `authorization-${connection.id}`;
    setBusyAction(operation);
    setActionError(null);
    clearSensitive();
    const requestStartedAt = monotonicNow();
    try {
      const authorization = await getSellerWorkspaceAuthorization(connection.id);
      showAuthorization(sessionFromResponse(connection.id, authorization, requestStartedAt));
    } catch (error) {
      if (errorCode(error) === 'authorization_expired') {
        markExpired(connection.id);
        clearSensitive();
      }
      if (!closeForCapabilityError(error)) setActionError(safeActionMessage(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerify = async (event: FormEvent) => {
    event.preventDefault();
    if (!authorizationSession) return;
    if (wholeBucket && !wholeBucketConfirmed) {
      setActionError('Confirm access to the whole bucket before connecting.');
      return;
    }
    const normalizedPrefix = scope.prefix.trim().replace(/^\/+|\/+$/g, '');
    if (!wholeBucket && (
      !normalizedPrefix
      || normalizedPrefix.split('/').includes('..')
      || /[\u0000-\u001F\u007F-\u009F]/.test(normalizedPrefix)
      || /[*?]/.test(normalizedPrefix)
      || normalizedPrefix.includes('${')
    )) {
      setActionError('Choose a valid folder in the bucket, or choose and confirm the whole bucket.');
      return;
    }
    const connectionId = authorizationSession.connectionId;
    const operation = `verify-${connectionId}`;
    const submittedScope: ConnectionVerifyRequest = {
      role_arn: scope.role_arn.trim(),
      bucket: scope.bucket.trim(),
      prefix: wholeBucket ? '' : normalizedPrefix,
      scope: wholeBucket ? 'whole_bucket' : 'prefix',
      ...(wholeBucket ? {whole_bucket_confirmed: true, confirmation_version: capabilities!.whole_bucket_confirmation!.version} : {}),
      region: scope.region.trim(),
    };
    setBusyAction(operation);
    setActionError(null);
    clearSensitive();
    try {
      const result = await verifySellerWorkspaceConnection(
        connectionId,
        submittedScope,
        keyFor(operation, JSON.stringify(submittedScope))
      );
      clearKey(operation);
      updateConnection(result.connection);
    } catch (error) {
      const code = errorCode(error);
      if (code === 'authorization_expired') {
        markExpired(connectionId);
        clearSensitive();
      }
      if (code === 'verification_failed') clearKey(operation);
      if (!closeForCapabilityError(error)) setActionError(safeActionMessage(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartRotation = async (connection: SellerWorkspaceConnection) => {
    const operation = `rotate-start-${connection.id}`;
    setBusyAction(operation);
    setActionError(null);
    clearSensitive();
    const requestStartedAt = monotonicNow();
    try {
      const result = await rotateSellerWorkspaceConnection(
        connection.id,
        'start',
        keyFor(operation)
      );
      clearKey(operation);
      updateConnection(result.connection);
      if (result.authorization) {
        showAuthorization(
          sessionFromResponse(connection.id, result.authorization, requestStartedAt)
        );
      } else {
        setActionError('Rotation setup values are unavailable. Open the rotation to try again.');
      }
    } catch (error) {
      if (!closeForCapabilityError(error)) setActionError(safeActionMessage(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCompleteRotation = async () => {
    if (!authorizationSession) return;
    const connectionId = authorizationSession.connectionId;
    const operation = `rotate-complete-${connectionId}`;
    setBusyAction(operation);
    setActionError(null);
    clearSensitive();
    try {
      const result = await rotateSellerWorkspaceConnection(
        connectionId,
        'complete',
        keyFor(operation)
      );
      clearKey(operation);
      updateConnection(result.connection);
    } catch (error) {
      const code = errorCode(error);
      if (code === 'authorization_expired') clearSensitive();
      if (code === 'verification_failed') clearKey(operation);
      if (!closeForCapabilityError(error)) setActionError(safeActionMessage(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisconnect = async (connection: SellerWorkspaceConnection) => {
    const operation = `disconnect-${connection.id}`;
    setBusyAction(operation);
    setActionError(null);
    clearSensitive();
    try {
      const result = await disconnectSellerWorkspaceConnection(
        connection.id,
        keyFor(operation)
      );
      clearKey(operation);
      setDisconnectConfirmation(null);
      // A successful disconnect is terminal even if its response retains a stale status.
      updateConnection({ ...result.connection, status: 'revoked', revoked_at: result.connection.revoked_at ?? new Date().toISOString() });
      setKeyTarget(undefined);
    } catch (error) {
      if (!closeForCapabilityError(error)) setActionError(safeActionMessage(error));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopy = async (field: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
    } catch {
      setActionError('Copy was blocked by the browser. Select and copy the value manually.');
    }
  };

  const navigate = (nextView: WorkspaceView) => {
    setKeyTarget(undefined);
    clearSensitive();
    setActionError(null);
    setDisconnectConfirmation(null);
    setView(nextView);
  };

  const workspaceReady = pageState === 'ready';
  const showOwnerListings = !workspaceReady || view === 'manage';
  const recoveryPrerequisite = {
    loading: 'Wait for Workspace to finish loading to prepare a listing or check storage.',
    gated: 'Complete seller setup in Settings to prepare a listing or check storage.',
    unavailable: 'Preparing listings and checking storage here requires Workspace setup to be available.',
    error: 'Retry loading Workspace before preparing a listing or checking storage.',
    ready: undefined,
  }[pageState];

  let workspaceFallback: React.ReactNode;
  if (pageState === 'loading') {
    workspaceFallback = (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-gray-900">Seller Workspace</h1>
        <div className="flex items-center gap-3 py-12 text-sm text-gray-600" role="status">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-[#3F51B5] border-t-transparent" />
          <span>Checking AWS connection availability...</span>
        </div>
      </div>
    );
  } else if (pageState === 'unavailable') {
    workspaceFallback = (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-gray-900">Seller Workspace</h1>
        <StorageProviders capabilities={null} busy={null} onConnectAWS={handleCreate} />
        <div className="rounded-xl border border-gray-200 bg-white p-8 shadow-sm">
          <h2 className="text-lg font-semibold text-gray-900">Cloud storage setup is paused</h2>
          <p className="mt-2 text-sm text-gray-600">
            Cloud storage setup is not enabled here yet. Manage your existing listings while setup is paused.
          </p>
          <Link href="/dashboard/listings" className="mt-5 inline-flex rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white">Manage listings</Link>
        </div>
      </div>
    );
  } else if (pageState === 'gated') {
    workspaceFallback = (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-gray-900">Seller Workspace</h1>
        <div className="rounded-xl border border-gray-200 bg-white p-8 shadow-sm">
          <h2 className="text-lg font-semibold text-gray-900">Active seller access required</h2>
          <p className="mt-2 text-sm text-gray-600">
            Complete your seller setup to connect storage and prepare your data for buyers.
          </p>
          <Link href="/dashboard/settings" className="mt-5 inline-flex rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white">Go to seller settings</Link>
        </div>
      </div>
    );
  } else if (pageState === 'error') {
    workspaceFallback = (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-gray-900">Seller Workspace</h1>
        <div className="rounded-xl border border-red-200 bg-red-50 p-8">
          <h2 className="text-lg font-semibold text-red-900">Workspace could not be loaded</h2>
          <p className="mt-2 text-sm text-red-800">No connection actions are available until this check succeeds.</p>
          <button
            type="button"
            onClick={() => setRetryKey((value) => value + 1)}
            className="mt-4 rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  const sampleFilesAvailable = capabilities?.master.enabled === true &&
    capabilities.samples?.enabled === true && capabilities.samples.status === 'available';
  const sampleAmendmentsAvailable = sampleFilesAvailable &&
    capabilities?.sample_amendments?.enabled === true && capabilities.sample_amendments.status === 'available';
  const showAmendment = workspaceReady && sampleAmendmentsAvailable && !!sampleDraftId;
  const keyFormProps = keyForm && {
    wholeBucketConfirmation: capabilities?.whole_bucket_confirmation,
    connection: target,
    onClose: () => setKeyForm(current => current?.visit === keyForm.visit ? undefined : current),
    onSaved: (saved: SellerWorkspaceConnection) => {
      // Reconcile successful saves even after navigation, without rolling back a newer result.
      setConnections(current => {
        const existing = current.find(item => item.id === saved.id);
        if (existing && existing.version > saved.version) return current;
        return existing ? current.map(item => item.id === saved.id ? saved : item) : [...current, saved];
      });
      // Only the visit that submitted this save owns its dismissal.
      setKeyForm(current => current?.visit === keyForm.visit ? undefined : current);
    },
  };
  const regions = keyForm && keyForm.provider !== 'r2' ? connectorRegions(capabilities, keyForm.provider) : [];
  const showSavedData = capabilities?.master.enabled && capabilities.sources?.enabled && capabilities.sources.status === 'available';
  const showSavedListing = capabilities?.master.enabled && capabilities.drafts?.enabled && capabilities.drafts.status === 'available';

  return (
    <div className="space-y-6">
    {showAmendment && sampleDraftId && <SampleAmendmentEditor key={`${sessionIdentity}:${sampleDraftId}`} draftId={sampleDraftId}
      connections={availableConnections} refreshConnections={refreshConnections} onReturn={returnFromAmendment} onDisabled={hideSampleAmendments} />}
    <div hidden={showAmendment} className="space-y-6">
    {workspaceFallback ?? (
    <SellerListingDraftProvider
      enabled={capabilities?.master.enabled===true&&capabilities?.drafts?.enabled===true&&capabilities.drafts.status==='available'}
      sampleCapability={capabilities?.master.enabled===true&&capabilities?.drafts?.enabled===true&&capabilities.drafts.status==='available'&&capabilities?.samples?.enabled===true&&capabilities.samples.status==='available'}>
    <VectoraizImport />
    <GuidedListingFlow connections={availableCurrent} capabilities={capabilities} view={view} navigate={navigate}>
    <div className="space-y-6">
      <WorkspaceOverview connections={availableCurrent} view={view} onViewChange={navigate} />
      <WorkspacePanel active={view === 'data'} showReloadOnError crashPanel={showSavedData ? 'SavedWorkspaceData' : 'WorkspaceData'}>{showSavedData ? <SavedWorkspaceData connections={browsable} enabled={isStorageDiscoveryAvailable(capabilities)} sampleLimits={DEFAULT_SAMPLE_LIMITS} /> : <WorkspaceData connections={browsable} enabled={capabilities !== null && isStorageDiscoveryAvailable(capabilities)} />}</WorkspacePanel>
      <WorkspacePanel active={view === 'license'} showReloadOnError crashPanel="SavedLicenseStep"><SavedLicenseStep /></WorkspacePanel>
      <WorkspacePanel active={view === 'publish'}><GuidedPublishStep active={view === 'publish'} showSample={sampleFilesAvailable} /></WorkspacePanel>
      <WorkspacePanel active={view === 'listing'} showReloadOnError crashPanel={showSavedListing ? 'SavedListingEditor' : 'SellerListingEditor'}>{showSavedListing ? <SavedListingEditor active={view === 'listing'} assistant={capabilities.listing_assistant?.enabled && capabilities.listing_assistant.status === 'available' ? listingAssistant : undefined} /> : <SellerListingEditor active={view === 'listing'} assistant={capabilities?.master.enabled && capabilities.listing_assistant?.enabled && capabilities.listing_assistant.status === 'available' ? listingAssistant : undefined} />}</WorkspacePanel>
      <WorkspacePanel active={view === 'manage'}>
        {sampleNotice && <p role="status" className="mb-3 text-sm text-green-900">
          {sampleNotice === 'published' ? 'Free sample updated.' : SAMPLE_AMENDMENTS_DISABLED_MESSAGE}
          {sampleNotice === 'disabled-after-removal' && ` ${SAMPLE_DRAFT_COPY_REMOVED_MESSAGE} ${LIVE_SAMPLE_UNCHANGED_MESSAGE}`}
        </p>}
        <SellerPublications active={view === 'manage' && !showAmendment} refresh={publicationsRefresh}
        descriptionEdits={showSavedListing && !!capabilities?.sources?.enabled}
        sampleFilesAvailable={sampleFilesAvailable} sampleAmendmentsAvailable={sampleAmendmentsAvailable}
        onAmendment={id => {setSampleNotice(undefined);setAmendmentLocation(id);}} onSamplesDisabled={hideSampleAmendments}
        returnListingId={returnListingId} returnAfterPublication={sampleNotice === 'published'}
        onRefreshOwnerListings={() => {setOwnerListingsRefresh(value => value + 1);void refreshSampleCapabilities();}}
        enabled={capabilities?.master.enabled === true && capabilities.review?.enabled === true && capabilities.review.status === 'available'} /></WorkspacePanel>
      <WorkspacePanel active={view === 'review'}><SellerReview active={view === 'review'} showSample={sampleFilesAvailable} enabled={capabilities?.master.enabled === true && capabilities.review?.enabled === true && capabilities.review.status === 'available'} /></WorkspacePanel>
      <WorkspacePanel active={view === 'storage'}>
      <div className="space-y-6">
      {busyAction!==null&&<p role="status" className="text-sm text-gray-600">A storage connection action is in progress. Other connection actions will be available when it finishes.</p>}

      <StorageProviders capabilities={capabilities} busy={busyAction}
        onConnect={provider => {clearSensitive();setKeyTarget(null, provider);}} onConnectAWS={handleCreate} onConnectR2={() => {clearSensitive();setKeyTarget(partitionConnections(connections).current.find(connection => connection.provider === 'r2' && connection.status === 'pending_authorization') ?? null);}} />
      {view === 'storage' && keyForm && keyFormProps && (keyForm.provider === 'r2'
        ? <R2ConnectionForm key={keyForm.visit} {...keyFormProps}/>
        : !showAmendment && regions.length > 0 && (!target || regions.includes(target.region ?? '')) && <ConnectorForm {...keyFormProps} provider={keyForm.provider} regions={regions}
          key={JSON.stringify([sessionIdentity, keyForm.visit, target?.version, target?.scope, target?.prefix,
            disclosureVersion, keyFormProps.wholeBucketConfirmation?.version])}/>)}

      {actionError && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
          {actionError}
        </div>
      )}

      {authorizationSession && (
        <section className="rounded-xl border border-indigo-200 bg-white p-6 shadow-sm" aria-labelledby="aws-setup-title">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 ref={setupHeadingRef} tabIndex={-1} id="aws-setup-title" className="text-lg font-semibold text-gray-900">
                {authorizationSession.authorization.purpose === 'aws_external_id_rotation'
                  ? 'Reconnect / rotate AWS trust'
                  : 'Configure AWS trust'}
              </h2>
              <p className="mt-1 text-sm text-gray-600">
                In your AWS account, add this trust policy to the role for your data. Then return here to verify the connection.
              </p>
              <p className="mt-1 text-xs text-gray-500">
                Available until {formatDate(authorizationSession.authorization.expires_at)}.
              </p>
            </div>
            <button
              type="button"
              onClick={clearSensitive}
              className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Close setup values
            </button>
          </div>

          <div className="mt-6 space-y-4">
            <CopyValue
              label="ai.market AWS principal"
              value={authorizationSession.authorization.principal_arn}
              copied={copiedField === 'principal'}
              onCopy={() => handleCopy('principal', authorizationSession.authorization.principal_arn)}
            />
            <CopyValue
              label="ExternalId"
              value={authorizationSession.authorization.external_id}
              copied={copiedField === 'external-id'}
              onCopy={() => handleCopy('external-id', authorizationSession.authorization.external_id)}
            />
            <CopyValue
              label="Trust policy JSON"
              value={trustPolicyJSON}
              multiline
              copied={copiedField === 'trust-policy'}
              onCopy={() => handleCopy('trust-policy', trustPolicyJSON)}
            />
          </div>

          {authorizationSession.authorization.purpose === 'aws_external_id' ? (
            <form className="mt-6 space-y-4 border-t border-gray-200 pt-6" onSubmit={handleVerify} autoComplete="off">
              <div>
                <h3 className="font-medium text-gray-900">Choose the folder or bucket to connect</h3>
                <p className="mt-1 text-sm text-gray-600">
                  Enter the role you configured, then choose a folder or the whole S3 bucket containing your data.
                </p>
              </div>
              <ConnectionScopeChoice value={wholeBucket?'whole_bucket':'prefix'} confirmation={capabilities?.whole_bucket_confirmation} confirmed={wholeBucketConfirmed} onConfirm={setWholeBucketConfirmed} onChange={value=>{setScope(current=>({...current,scope:value}));setWholeBucketConfirmed(false);}} />
              <div className="grid gap-4 md:grid-cols-2">
                <label className="text-sm font-medium text-gray-700">
                  Role ARN
                  <input
                    required
                    value={scope.role_arn}
                    onChange={(event) => setScope((current) => ({ ...current, role_arn: event.target.value }))}
                    placeholder="arn:aws:iam::123456789012:role/seller-data"
                    spellCheck={false}
                    className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm focus:border-[#3F51B5] focus:outline-none focus:ring-1 focus:ring-[#3F51B5]"
                  />
                </label>
                <label className="text-sm font-medium text-gray-700">
                  Bucket
                  <input
                    required
                    value={scope.bucket}
                    onChange={(event) => {setScope((current) => ({ ...current, bucket: event.target.value }));setWholeBucketConfirmed(false);}}
                    placeholder="seller-data-bucket"
                    spellCheck={false}
                    className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm focus:border-[#3F51B5] focus:outline-none focus:ring-1 focus:ring-[#3F51B5]"
                  />
                </label>
                {!wholeBucket && <label className="text-sm font-medium text-gray-700">
                  Non-root prefix
                  <input
                    required
                    value={scope.prefix}
                    onChange={(event) => setScope((current) => ({ ...current, prefix: event.target.value }))}
                    placeholder="ai-market/data"
                    spellCheck={false}
                    className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm focus:border-[#3F51B5] focus:outline-none focus:ring-1 focus:ring-[#3F51B5]"
                  />
                </label>}
                <label className="text-sm font-medium text-gray-700">
                  AWS region
                  <input
                    required
                    value={scope.region}
                    onChange={(event) => setScope((current) => ({ ...current, region: event.target.value }))}
                    placeholder="eu-west-1"
                    spellCheck={false}
                    className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm focus:border-[#3F51B5] focus:outline-none focus:ring-1 focus:ring-[#3F51B5]"
                  />
                </label>
              </div>
              <button
                type="submit"
                disabled={busyAction !== null || (wholeBucket && !wholeBucketConfirmed)}
                className="rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#303F9F] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyAction?.startsWith('verify-') ? 'Verifying...' : 'Verify AWS connection'}
              </button>
            </form>
          ) : (
            <div className="mt-6 border-t border-gray-200 pt-6">
              <h3 className="font-medium text-gray-900">Complete rotation</h3>
              <p className="mt-1 text-sm text-gray-600">
                Update the AWS trust policy with the new ExternalId, then explicitly complete verification.
              </p>
              <button
                type="button"
                onClick={handleCompleteRotation}
                disabled={busyAction !== null}
                className="mt-4 rounded-lg bg-[#3F51B5] px-4 py-2 text-sm font-medium text-white hover:bg-[#303F9F] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busyAction?.startsWith('rotate-complete-') ? 'Completing...' : 'Complete reconnect / rotation'}
              </button>
            </div>
          )}
        </section>
      )}

      {currentConnections.length === 0 ? (
        <div className="rounded-xl border border-gray-200 bg-white p-12 text-center shadow-sm">
          <h2 className="text-lg font-medium text-gray-900">No active storage connections</h2>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-gray-500">{hasConnectors ? 'Add a connection to a bucket you own.' : 'Start with Add AWS connection. You will need access to your AWS account, the bucket containing your data, and the folder you want to connect.'}</p>
          <p className="mt-4 text-xs text-gray-500">Connecting storage does not publish your data.</p>
        </div>
      ) : (
        <section className="space-y-4" aria-label="Storage connections">
          {currentConnections.map((connection) => {
            const status = STATUS_PRESENTATION[connection.status];
            const terminal = ['expired', 'revoked', 'disabled'].includes(connection.status);
            const rotationPending = connection.rotation_substate === 'pending_verification';
            const awaitingSetup = connection.status === 'pending_authorization';
            const providerLabel=providerNames[connection.provider];
            return (
              <article key={connection.id} className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-3">
                      <h2 className="break-all text-lg font-semibold text-gray-900">{connection.bucket || `${providerLabel} connection`}</h2>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${status.classes}`}>
                        {status.label}
                      </span>
                    </div>
                    <p className="mt-1 break-all text-xs text-gray-500">{providerLabel} · {connectionScopeLabel(connection)}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {awaitingSetup && (connection.provider === 'aws' || connection.provider === 'r2') && (
                      <button
                        type="button"
                        onClick={() => connection.provider === 'r2' ? setKeyTarget(connection) : handleOpenAuthorization(connection)}
                        disabled={busyAction !== null}
                        className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                      >
                        {busyAction === `authorization-${connection.id}` ? 'Opening...' : 'Open setup values'}
                      </button>
                    )}
                    {connection.status === 'verified' && rotationPending && (connection.provider === 'aws' || connection.provider === 'r2') && (
                      <button
                        type="button"
                        onClick={() => connection.provider === 'r2' ? setKeyTarget(connection) : handleOpenAuthorization(connection)}
                        disabled={busyAction !== null}
                        className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                      >
                        Resume reconnect / rotation
                      </button>
                    )}
                    {connection.status === 'verified' && !rotationPending && availableCurrent.includes(connection) && (
                      <button
                        type="button"
                        onClick={() => connection.provider === 'aws' ? handleStartRotation(connection) : setKeyTarget(connection, connection.provider)}
                        disabled={busyAction !== null}
                        className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                      >
                        {connection.provider === 'aws' ? 'Start reconnect / rotation' : 'Replace access keys'}
                      </button>
                    )}
                    {!terminal && (
                      <button
                        type="button"
                        onClick={() => setDisconnectConfirmation(connection.id)}
                        disabled={busyAction !== null}
                        className="rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                      >
                        Disconnect
                      </button>
                    )}
                  </div>
                </div>

                {connection.status === 'expired' && (
                  <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                    This pending connection expired and cannot be verified. Create a new connection to receive new setup values.
                  </div>
                )}

                {connection.status === 'verified' && (
                  <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-3">
                    <div><dt className="text-gray-500">{connection.scope === 'whole_bucket' ? 'Connected scope' : 'Connected folder'}</dt><dd className="mt-1 break-all text-gray-900">{connection.scope === 'whole_bucket' ? 'Whole bucket' : connection.prefix}</dd></div>
                    <div><dt className="text-gray-500">Region</dt><dd className="mt-1 font-mono text-gray-900">{connection.region}</dd></div>
                    <div><dt className="text-gray-500">Verified</dt><dd className="mt-1 text-gray-900">{formatDate(connection.verified_at)}</dd></div>
                  </dl>
                )}
                <details className="mt-5 border-t border-gray-100 pt-4 text-xs text-gray-500">
                  <summary className="cursor-pointer font-medium text-gray-600">Connection details</summary>
                  <dl className="mt-3 space-y-3">
                    <div><dt>Connection ID</dt><dd className="mt-1 break-all font-mono">{connection.id}</dd></div>
                    {connection.role_arn && <div><dt>Role ARN</dt><dd className="mt-1 break-all font-mono">{connection.role_arn}</dd></div>}
                  </dl>
                </details>

                {rotationPending && (
                  <p className="mt-4 text-sm text-amber-800">
                    Reconnect / rotation is waiting for the new trust policy. Complete it by {formatDate(connection.rotation_deadline)}.
                  </p>
                )}

                {disconnectConfirmation === connection.id && (
                  <WorkspaceConfirmation label="Confirm disconnect" className="mt-5 rounded-lg border border-red-200 bg-red-50 p-4">
                    <p className="text-sm font-medium text-red-900">
                      Disconnect this storage connection? ai.market will no longer use this connection.
                    </p>
                    <div className="mt-3 flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleDisconnect(connection)}
                        disabled={busyAction !== null}
                        className="rounded-lg bg-red-700 px-3 py-2 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
                      >
                        {busyAction === `disconnect-${connection.id}` ? 'Disconnecting...' : 'Confirm disconnect'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setDisconnectConfirmation(null)}
                        disabled={busyAction !== null}
                        className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                      >
                        Cancel
                      </button>
                    </div>
                  </WorkspaceConfirmation>
                )}
              </article>
            );
          })}
        </section>
      )}
      {previousConnections.length > 0 && (
        <div className="border-t border-gray-200 pt-4">
          <button type="button" aria-expanded={previousExpanded} aria-controls="previous-connections" onClick={() => setPreviousExpanded(value => !value)} className="rounded px-2 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 focus-visible:outline-2 focus-visible:outline-indigo-600">
            Previous connections ({previousConnections.length})
          </button>
          {previousExpanded && (
            <ul id="previous-connections" aria-label="Previous connections" className="mt-2 divide-y divide-gray-100">
              {previousGroups.map(group => {
                const newest = group[0];
                return <li key={newest.id} className="px-2 py-3 text-sm text-gray-600">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="break-all font-medium">{connectionName(newest)}</span>
                    {group.length > 1 && <span>x{group.length}</span>}
                    <span>{providerNames[newest.provider]}{connectionScopeLabel(newest) ? ` · ${connectionScopeLabel(newest)}` : ''}</span>
                    <span>{STATUS_PRESENTATION[newest.status].label}</span>
                  </div>
                  <details className="mt-2 text-xs">
                    <summary className="cursor-pointer">Connection details</summary>
                    <ul className="mt-2 space-y-2">
                      {group.map(connection => <li key={connection.id} className="break-all">
                        <span>{STATUS_PRESENTATION[connection.status].label} · </span>
                        <span className="font-mono">{connection.id}</span>
                        {connection.role_arn && <span> · {connection.role_arn}</span>}
                      </li>)}
                    </ul>
                  </details>
                </li>;
              })}
            </ul>
          )}
        </div>
      )}
      <StepNext from="storage" />
      </div>
      </WorkspacePanel>
    </div>
    </GuidedListingFlow>
    </SellerListingDraftProvider>
    )}
      <SellerListingRemoval active={showOwnerListings} compact={!workspaceReady}
        refresh={ownerListingsRefresh} onChange={() => setPublicationsRefresh(value => value + 1)}
        onOpenConfirmation={() => setView('manage')}
        onRecovery={workspaceReady ? navigate : undefined} recoveryPrerequisite={recoveryPrerequisite} />
    </div>
    </div>
  );
}
