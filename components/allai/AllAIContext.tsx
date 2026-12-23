'use client';

import { REQUEST_FORM_PATH, readRequestPrefillTarget } from '@/lib/request-prefill';

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useRef,
  useEffect,
  useLayoutEffect,
  type ReactNode,
} from 'react';
import { AllAISupportBridge } from './AllAISupportBridge';
import { usePathname } from 'next/navigation';
import { authSessionIdentity, useAuthStore } from '@/store/auth';
import type { ListingDraftScope } from '@/lib/continuity/listing-seller-draft';
import { authSessionOwner, subscribeAuthSessionOwner, installAuthSessionOwnerSignals } from '@/lib/auth-session-owner';
import { OrderIssueSession } from '@/lib/order-issue-report';
import { gatewayChatContext, isGatewayContextPage } from '@/types/sellerGateway';
import { trackPairingReceiptOwner } from '@/lib/gateway-access';
import { canonicalOrderId, isOrderDetailPath } from '@/lib/order-route';
import { support, type OrderViewFailure } from '@/api/support';
import {
  createAnonymousSession,
  getAnonymousChatStatus,
  readAnonymousMessageStream,
  sendAnonymousMessage,
  isGatewayOnboardingQuestion,
  isTicketStatusEvent,
  type AnonymousMessagePayload,
} from '@/api/anonymousChat';
import type { TicketStatusCardData } from './TicketStatusCard';
import { anonymousFallbackDestinations, type FallbackDestinations } from '@/lib/anonymous-allai-fallback';
import {
  ANONYMOUS_ALLAI_LOCALES,
  anonymousAllAIResources,
  isAnonymousSafeOutcome,
  isListingSellerFallback,
  preferredAnonymousAllAILocale,
  type AnonymousAllAILocale,
  type AnonymousSafeOutcome,
} from '@/lib/i18n/anonymous-allai';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
const SESSION_KEY = 'allai-session-id';

export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  failureNotice?: string;
  listingFailure?: 'error' | 'timeout';
  fallbackDestinations?: FallbackDestinations;
  showAimDataSetupGuide?: boolean;
  timestamp: number;
  ticketStatusCards?: TicketStatusCardData[];
  historical?: boolean;
  factRevisionSet?: string;
  safeOutcome?: AnonymousSafeOutcome;
  pricingRecoveryEligible?: boolean;
  nextStep?: AnonymousNextStep;
  sellerQuestion?: string;
}

export interface AnonymousNextStep {
  action: string;
  label: string;
  url: string;
  requires_account: boolean;
}

export interface FieldProposalEvent {
  field: string;
  value: string;
  reasoning: string;
}

export interface ListingChatVisit {
  id: number;
  scope: ListingDraftScope;
  signedIn: boolean;
  current: () => boolean;
  sessionId?: string;
}

interface AllAIContextValue {
  listingVisit?: ListingChatVisit | null;
  registerPublicListing?: (scope: ListingDraftScope) => () => void;
  registerGatewayLocators?: (gatewayId?: string | null, attemptId?: string, listingId?: string) => () => void;
  supportSession?: OrderIssueSession | null;
  openSupportConversation?: (session: OrderIssueSession) => void;
  leaveSupportConversation?: () => void;
  reportSession?: OrderIssueSession | null;
  openReportIssue: (orderId: string, proposalId?: string, failure?: OrderViewFailure) => void;
  leaveReportIssue: () => void;
  separateViewReport?: () => void;
  previousReports?: OrderIssueSession[];
  selectReport?: (session: OrderIssueSession) => void;
  isOpen: boolean;
  open: () => void;
  close: () => void;
  toggle: () => void;
  messages: Message[];
  isStreaming: boolean;
  sendMessage: (text: string, source?: 'typed') => Promise<void>;
  page: string;
  isSignedIn: boolean;
  locale: AnonymousAllAILocale;
  setLocale: (locale: AnonymousAllAILocale) => void;
  anonymousSurfaceActive: boolean;
  anonymousAvailable: boolean;
  // Wizard bridge callbacks
  onFieldProposal: ((proposal: FieldProposalEvent) => void) | null;
  setOnFieldProposal: (cb: ((proposal: FieldProposalEvent) => void) | null) => void;
  onBatchProposal: ((proposals: FieldProposalEvent[]) => void) | null;
  setOnBatchProposal: (cb: ((proposals: FieldProposalEvent[]) => void) | null) => void;
  // Form snapshot getter for G1-M1
  formSnapshotGetter: (() => Record<string, any>) | null;
  setFormSnapshotGetter: (getter: (() => Record<string, any>) | null) => void;
}

const AllAIContext = createContext<AllAIContextValue | null>(null);

const ANONYMOUS_SURFACE_ROUTES = new Set(['/', '/find-data', '/search']);

function isAnonymousSurfaceActive(pathname: string, user: unknown) {
  return !user && ANONYMOUS_SURFACE_ROUTES.has(pathname);
}

function isTicketStatusCard(value: unknown): value is TicketStatusCardData {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.public_ref === 'string' &&
    typeof candidate.status === 'string' &&
    typeof candidate.priority === 'string' &&
    typeof candidate.issue_class === 'string' &&
    typeof candidate.collapsed === 'boolean' &&
    typeof candidate.updated_at === 'string' &&
    (typeof candidate.last_ticket_message_at === 'string' || candidate.last_ticket_message_at === null)
  );
}

function coerceTicketStatusCards(value: unknown): TicketStatusCardData[] | null {
  if (!Array.isArray(value)) return null;
  const cards = value.filter(isTicketStatusCard);
  return cards.length > 0 ? cards : null;
}

function extractTicketStatusCards(evt: Record<string, any>): TicketStatusCardData[] | null {
  return (
    coerceTicketStatusCards(evt.ticket_status_cards) ??
    coerceTicketStatusCards(evt.cards) ??
    coerceTicketStatusCards(evt.data?.ticket_status_cards) ??
    coerceTicketStatusCards(evt.payload?.ticket_status_cards) ??
    coerceTicketStatusCards(evt.result?.ticket_status_cards) ??
    coerceTicketStatusCards(evt.result?.cards) ??
    null
  );
}

function isAnonymousNextStep(value: unknown): value is AnonymousNextStep {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.action !== 'string' ||
    typeof candidate.label !== 'string' ||
    candidate.label.length === 0 ||
    typeof candidate.url !== 'string' ||
    !candidate.url.startsWith('/') ||
    candidate.url.startsWith('//') ||
    typeof candidate.requires_account !== 'boolean'
  ) return false;

  if (candidate.action === 'post_request') {
    return candidate.requires_account &&
      (candidate.url === REQUEST_FORM_PATH || Boolean(readRequestPrefillTarget(candidate.url)));
  }

  const path = candidate.url.split('?', 1)[0].split('#', 1)[0].replace(/\/$/, '') || '/';
  const publicRoutes: Record<string, string> = {
    browse_listings: '/listings',
    refine_search: '/find-data',
    view_terms: '/legal/terms',
    view_pricing: '/pricing',
    view_privacy: '/legal/privacy',
    view_protocol: '/protocol',
    view_aim_data: '/aim-data',
  };
  const accountRoutes: Record<string, string> = {
    publish_listing: '/partner',
    buy_listing: '/listings',
    save_listing: '/listings',
    view_account: '/dashboard',
  };
  const accountRoute = accountRoutes[candidate.action];
  if (accountRoute) {
    const allowsDescendants = candidate.action === 'buy_listing' || candidate.action === 'save_listing';
    return candidate.requires_account &&
      (path === accountRoute || (allowsDescendants && path.startsWith(`${accountRoute}/`)));
  }
  const publicRoute = publicRoutes[candidate.action];
  return Boolean(publicRoute) && !candidate.requires_account &&
    (path === publicRoute || (candidate.action === 'browse_listings' && path.startsWith(`${publicRoute}/`)));
}

export function useAllAI() {
  const ctx = useContext(AllAIContext);
  if (!ctx) throw new Error('useAllAI must be used within AllAIProvider');
  return ctx;
}

export function useGatewayAllAILocators(gatewayId?: string | null, attemptId?: string, listingId?: string,
  active = Boolean(gatewayId || attemptId || listingId)): void {
  const register = useContext(AllAIContext)?.registerGatewayLocators;
  useLayoutEffect(() => active ? register?.(gatewayId, attemptId, listingId) : undefined, [active, register, gatewayId, attemptId, listingId]);
}

export function usePublicListingAllAI(listingId: string, slug: string) {
  const register = useContext(AllAIContext)?.registerPublicListing;
  useLayoutEffect(() => register?.({ listingId, destination: `/listings/${encodeURIComponent(slug)}` }),
    [register, listingId, slug]);
}

export function useAllAILocale() {
  const context = useContext(AllAIContext);
  return context?.locale ?? preferredAnonymousAllAILocale(
    typeof navigator === 'undefined' ? undefined : navigator.language
  );
}

export function AllAIProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  useEffect(installAuthSessionOwnerSignals, []);
  const contextPath = pathname.startsWith('/checkout/h/') ? '/checkout/h' : pathname;
  const { user, token, hydrated, isAuthenticated } = useAuthStore();
  const gatewayPath = isGatewayContextPage(pathname);
  const gatewayLocators = useRef<{ context: AnonymousMessagePayload['context']; path: string; owner: number; userId: string } | null>(null);
  const gatewayTurn = useRef<AbortController | null>(null);
  const gatewaySession = useRef<string | null>(null);
  const privateGatewayConversation = useRef<string | null>(null);
  const privateOwner = user?.id && token ? user.id : null;
  const registerGatewayLocators = useCallback((gatewayId?: string | null, attemptId?: string, listingId?: string) => {
    const auth = useAuthStore.getState();
    const context = gatewayChatContext(gatewayId, attemptId, listingId);
    if (!privateOwner || auth.user?.id !== privateOwner || !auth.token ||
        (!gatewayPath && (!context.listing_id || pathname !== `/dashboard/listings/${context.listing_id}/edit`))) return () => {};
    const entry = { context, path: pathname, owner: authSessionOwner(), userId: privateOwner };
    gatewayLocators.current = entry;
    return () => { if (gatewayLocators.current === entry) gatewayLocators.current = null; };
  }, [gatewayPath, pathname, privateOwner]);
  const [isOpen, setIsOpen] = useState(false);
  const supportRef = useRef<OrderIssueSession | null>(null);
  const [supportSession, setSupportSession] = useState<OrderIssueSession | null>(null);
  const openSupportConversation = useCallback((session: OrderIssueSession) => {
    if (!session.current()) return;
    if (supportRef.current !== session) { supportRef.current?.suspendConversation(); reportRef.current?.suspendConversation(); }
    supportRef.current = session; setSupportSession(session); setIsOpen(true);
  }, []);
  const leaveSupportConversation = useCallback(() => { supportRef.current?.suspendConversation(); supportRef.current = null; setSupportSession(null); }, []);
  const [reportSession, setReportSession] = useState<OrderIssueSession | null>(null);
  const [previousReports, setPreviousReports] = useState<OrderIssueSession[]>([]);
  const previousRef = useRef<OrderIssueSession[]>([]);
  const reportRef = useRef<OrderIssueSession | null>(null);
  const reportPathRef = useRef(pathname);
  reportPathRef.current = pathname;
  const leaveReportIssue = useCallback(() => {
    reportRef.current?.retire();
    previousRef.current.forEach(s => s.retire()); previousRef.current = []; setPreviousReports([]);
    reportRef.current = null;
    setReportSession(null);
  }, []);
  useEffect(() => () => { reportRef.current?.retire(); previousRef.current.forEach(s => s.retire()); }, []);
  useEffect(() => subscribeAuthSessionOwner(() => {
    leaveReportIssue(); supportRef.current = null; setSupportSession(null);
  }), [leaveReportIssue]);
  useLayoutEffect(() => {
    const visit = reportRef.current;
    if (visit && !isOrderDetailPath(pathname, visit.orderId)) leaveReportIssue();
  }, [pathname, leaveReportIssue]);
  useEffect(() => {
    if (reportRef.current && !reportRef.current.current()) leaveReportIssue();
    setSupportSession(s => s?.current() ? s : null);
  }, [user, token, leaveReportIssue]);
  const openReportIssue = useCallback((orderId: string, proposalId?: string, failure?: OrderViewFailure) => {
    orderId = canonicalOrderId(orderId);
    if (!isOrderDetailPath(reportPathRef.current, orderId)) return;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    abortRef.current?.abort();
    if (reportRef.current?.orderId !== orderId || !reportRef.current.current() ||
      (proposalId && reportRef.current.getSnapshot().proposal?.proposal_id !== proposalId)) {
      reportRef.current?.retire();
      const visit = new OrderIssueSession(orderId, support, proposalId ?? null, failure);
      reportRef.current = visit;
      void visit.open();
    }
    if (failure) reportRef.current?.observeFailure(failure);
    supportRef.current?.suspendConversation(); supportRef.current = null; setSupportSession(null);
    setReportSession(reportRef.current);
    setIsOpen(true);
  }, []);
  const separateViewReport = useCallback(() => {
    const original = reportRef.current;
    if (!original?.current() || !original.observedFailure) return;
    original.suspendRecovery(); original.suspendConversation();
    previousRef.current = [...previousRef.current, original]; setPreviousReports(previousRef.current);
    const session = new OrderIssueSession(original.orderId, support, null, original.observedFailure);
    session.fresh(); reportRef.current = session; setReportSession(session); void session.open();
  }, []);
  const selectReport = useCallback((session: OrderIssueSession) => {
    if (!session.current() || !isOrderDetailPath(reportPathRef.current, session.orderId)) return;
    const current = reportRef.current;
    current?.suspendRecovery(); current?.suspendConversation();
    supportRef.current?.suspendConversation(); supportRef.current = null; setSupportSession(null);
    previousRef.current = previousRef.current.filter(s => s !== session);
    if (current && current !== session) previousRef.current.push(current);
    setPreviousReports(previousRef.current); reportRef.current = session; setReportSession(session);
  }, []);
  const [generalMessages, setGeneralMessages] = useState<Message[]>([]);
  const [listingMessages, setListingMessages] = useState<Message[]>([]);
  const greetingSentRef = useRef(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [locale, setLocale] = useState<AnonymousAllAILocale>('en');
  const anonymousSurfaceActive = isAnonymousSurfaceActive(pathname, user);
  const [anonymousStatus, setAnonymousStatus] = useState({ pathname: '', available: false });
  const anonymousAvailable =
    !anonymousSurfaceActive ||
    (anonymousStatus.pathname === pathname && anonymousStatus.available);
  const sessionIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const listingRegistration = useRef<ListingDraftScope | null>(null);
  const listingGreetingSent = useRef(false);
  const [listingVisit, setListingVisit] = useState<ListingChatVisit | null>(null);
  const listingVisitRef = useRef<ListingChatVisit | null>(null);
  const nextId = useRef(0);
  const localConversationStartedRef = useRef(false);
  const listingLane = listingRegistration.current?.destination === pathname;
  const messages = listingLane ? listingMessages : generalMessages;

  const resetListingChat = useCallback((scope: ListingDraftScope | null) => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setListingMessages([]);
    listingGreetingSent.current = false;
    const owner = authSessionOwner();
    const auth = useAuthStore.getState();
    const identity = authSessionIdentity(auth);
    const signedIn = auth.isAuthenticated && Boolean(identity);
    const visit: ListingChatVisit | null = scope && {
      id: ++nextId.current, scope, signedIn,
      current: () => {
        const state = useAuthStore.getState();
        return listingVisitRef.current === visit && reportPathRef.current === scope.destination &&
          authSessionOwner() === owner && state.isAuthenticated === auth.isAuthenticated &&
          authSessionIdentity(state) === identity;
      },
    };
    listingVisitRef.current = visit;
    setListingVisit(visit);
  }, []);

  const registerPublicListing = useCallback((scope: ListingDraftScope) => {
    if (scope.destination !== pathname) return () => {};
    listingRegistration.current = scope;
    resetListingChat(scope);
    return () => {
      if (listingRegistration.current !== scope) return;
      listingRegistration.current = null;
      resetListingChat(null);
    };
  }, [pathname, resetListingChat]);

  useLayoutEffect(() => {
    const reset = () => {
      if (listingRegistration.current) resetListingChat(listingRegistration.current);
    };
    const stopOwner = subscribeAuthSessionOwner(reset);
    const stopStore = useAuthStore.subscribe((state, prior) => {
      if (listingRegistration.current && (state.isAuthenticated !== prior.isAuthenticated ||
        authSessionIdentity(state) !== authSessionIdentity(prior))) reset();
    });
    const hide = () => {
      if (listingRegistration.current) resetListingChat(null);
    };
    window.addEventListener('pagehide', hide);
    return () => {
      stopOwner();
      stopStore();
      window.removeEventListener('pagehide', hide);
    };
  }, [resetListingChat]);

  const clearPrivateGatewayConversation = useCallback(() => {
    const pendingGatewayTurn = gatewayTurn.current;
    gatewayLocators.current = null;
    gatewaySession.current = null;
    gatewayTurn.current?.abort();
    if (abortRef.current === gatewayTurn.current && gatewayTurn.current) {
      abortRef.current = null;
      setIsStreaming(false);
    }
    gatewayTurn.current = null;
    if (privateGatewayConversation.current || pendingGatewayTurn) {
      privateGatewayConversation.current = null;
      setGeneralMessages([]);
      greetingSentRef.current = false;
    }
  }, []);
  useLayoutEffect(() => subscribeAuthSessionOwner(clearPrivateGatewayConversation), [clearPrivateGatewayConversation]);
  useLayoutEffect(() => {
    if (privateOwner || (hydrated && !isAuthenticated)) trackPairingReceiptOwner(privateOwner);
    if (gatewayLocators.current && gatewayLocators.current.userId !== privateOwner) gatewayLocators.current = null;
    if (privateGatewayConversation.current && privateGatewayConversation.current !== privateOwner) {
      clearPrivateGatewayConversation();
    }
  }, [clearPrivateGatewayConversation, hydrated, isAuthenticated, privateOwner]);
  useLayoutEffect(() => useAuthStore.subscribe((current, prior) => {
    if (current.user?.id !== prior.user?.id || current.user?.role !== prior.user?.role || (!!current.token !== !!prior.token)) {
      clearPrivateGatewayConversation();
    }
  }), [clearPrivateGatewayConversation]);
  useLayoutEffect(() => () => gatewayTurn.current?.abort(), [pathname]);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  // Wizard bridge callbacks
  const onFieldProposalRef = useRef<((proposal: FieldProposalEvent) => void) | null>(null);
  const onBatchProposalRef = useRef<((proposals: FieldProposalEvent[]) => void) | null>(null);
  const formSnapshotGetterRef = useRef<(() => Record<string, any>) | null>(null);

  const [onFieldProposalState, setOnFieldProposalState] = useState<((proposal: FieldProposalEvent) => void) | null>(null);
  const [onBatchProposalState, setOnBatchProposalState] = useState<((proposals: FieldProposalEvent[]) => void) | null>(null);
  const [formSnapshotGetterState, setFormSnapshotGetterState] = useState<(() => Record<string, any>) | null>(null);

  useEffect(() => {
    // Initialize once. Route and authentication changes keep the visitor's choice.
    setLocale(preferredAnonymousAllAILocale(navigator.language));
  }, []);

  useEffect(() => {
    if (!anonymousSurfaceActive) return;

    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      let refreshSeconds = 5;
      try {
        const status = await getAnonymousChatStatus();
        if (!active) return;
        const supportedLocales = new Set(status.supported_locales);
        const localesMatch =
          supportedLocales.size === ANONYMOUS_ALLAI_LOCALES.length &&
          status.supported_locales.length === ANONYMOUS_ALLAI_LOCALES.length &&
          ANONYMOUS_ALLAI_LOCALES.every((item) => supportedLocales.has(item));
        setAnonymousStatus({
          pathname,
          available: status.available === true && localesMatch,
        });
        refreshSeconds = Math.max(1, status.cache_seconds || 5);
      } catch {
        if (active) setAnonymousStatus({ pathname, available: false });
      }
      if (active) timer = setTimeout(refresh, refreshSeconds * 1000);
    };
    void refresh();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [anonymousSurfaceActive, pathname]);

  const setOnFieldProposal = useCallback((cb: ((proposal: FieldProposalEvent) => void) | null) => {
    onFieldProposalRef.current = cb;
    setOnFieldProposalState(() => cb);
  }, []);

  const setOnBatchProposal = useCallback((cb: ((proposals: FieldProposalEvent[]) => void) | null) => {
    onBatchProposalRef.current = cb;
    setOnBatchProposalState(() => cb);
  }, []);

  const setFormSnapshotGetter = useCallback((getter: (() => Record<string, any>) | null) => {
    formSnapshotGetterRef.current = getter;
    setFormSnapshotGetterState(() => getter);
  }, []);

  // Restore session on mount
  useEffect(() => {
    const stored = sessionStorage.getItem(SESSION_KEY);
    if (stored) {
      sessionIdRef.current = stored;
      fetch(`${API_URL}/api/allai/support/anonymous/session/${stored}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!data) {
            // Session expired or not found - clear stale reference
            if (sessionIdRef.current === stored) {
              sessionIdRef.current = null;
            }
            if (sessionStorage.getItem(SESSION_KEY) === stored) {
              sessionStorage.removeItem(SESSION_KEY);
            }
            return;
          }
          if (
            sessionIdRef.current !== stored ||
            sessionStorage.getItem(SESSION_KEY) !== stored ||
            localConversationStartedRef.current
          ) {
            return;
          }
          if (data.messages?.length) {
            setGeneralMessages(
              data.messages.map((m: any, i: number) => ({
                id: `restored-${i}`,
                role: m.role,
                content: m.content,
                timestamp: Date.now(),
                historical: true,
                factRevisionSet: typeof m.fact_revision_set === 'string' ? m.fact_revision_set : undefined,
                ticketStatusCards: coerceTicketStatusCards(m.ticket_status_cards ?? m.ticketStatusCards) ?? undefined,
              }))
            );
          }
        })
        .catch(() => {
          if (sessionIdRef.current === stored) {
            sessionIdRef.current = null;
          }
          if (sessionStorage.getItem(SESSION_KEY) === stored) {
            sessionStorage.removeItem(SESSION_KEY);
          }
        });
    }
  }, []);

  // Greeting for logged-in users (QA-5)
  useEffect(() => {
    if (listingLane && !listingVisit?.current()) return;
    const greeted = listingLane ? listingGreetingSent : greetingSentRef;
    const setMessages = listingLane ? setListingMessages : setGeneralMessages;
    if (isOpen && !greeted.current && messages.length === 0 && user) {
      greeted.current = true;
      const name = user.first_name || user.email?.split('@')[0] || '';
      const greeting = user.role === 'seller'
        ? `Hey${name ? ' ' + name : ''}, would you like help with your listings, marketplace trends, or questions about ai.market?`
        : `Hey${name ? ' ' + name : ''}! I can help you find data, submit requests, or answer questions about ai.market. What can I help with?`;
      setMessages([{
        id: 'greeting-0',
        role: 'assistant',
        content: greeting,
        timestamp: Date.now(),
      }]);
    } else if (isOpen && !greeted.current && messages.length === 0 && !user) {
      greeted.current = true;
      setMessages([{
        id: 'greeting-0',
        role: 'assistant',
        content: anonymousSurfaceActive
          ? anonymousAllAIResources(locale).greeting
          : "Hey! I'm allAI - your guide to ai.market. I can help you find data, learn about vectorAIz, or answer any questions. What are you looking for?",
        timestamp: Date.now(),
      }]);
    }
  }, [anonymousSurfaceActive, isOpen, listingLane, listingVisit, locale, messages.length, user]);

  const ensureSession = useCallback(async (): Promise<string> => {
    if (sessionIdRef.current) return sessionIdRef.current;
    const sessionId = await createAnonymousSession();
    sessionIdRef.current = sessionId;
    sessionStorage.setItem(SESSION_KEY, sessionId);
    return sessionId;
  }, []);

  const sendMessage = useCallback(
    async (text: string, source?: 'typed') => {
      const trimmed = text.trim();
      if (!trimmed || isStreaming || abortRef.current) return;
      const visit = listingVisitRef.current;
      if (listingRegistration.current && !visit?.current()) return;
      const setMessages = visit ? setListingMessages : setGeneralMessages;
      const listingMatch = pathname.match(/^\/listings\/([^/]+)\/?$/);
      const sellerQuestion = visit && source === 'typed' ? text : undefined;
      const resources = anonymousAllAIResources(locale);
      const showAimDataSetupGuide = !user && contextPath === '/aim-data';
      if (trimmed.length > 4000) {
        setMessages((prev) => [...prev, {
          id: `assistant-${Date.now()}`,
          role: 'assistant',
          content: resources.safeOutcomes.message_too_long,
          safeOutcome: 'message_too_long',
          showAimDataSetupGuide,
          timestamp: Date.now(),
        }]);
        return;
      }
      supportRef.current?.suspendConversation(); supportRef.current = null; setSupportSession(null);
      // This is the general lane, including notification and wizard callers.
      // The report composer sends explicitly through its visit's guide command.
      if (reportRef.current) {
        if (reportRef.current.current() && isOrderDetailPath(reportPathRef.current, reportRef.current.orderId)) {
          // Keep unresolved commands in visit memory, outside the general history.
          setReportSession(null);
        } else leaveReportIssue();
      }
      if (anonymousSurfaceActive && !anonymousAvailable) {
        setMessages((prev) => [
          ...prev,
          {
            id: `assistant-${Date.now()}`,
            role: 'assistant',
            content: resources.safeOutcomes.surface_disabled,
            safeOutcome: 'surface_disabled',
            timestamp: Date.now(),
          },
        ]);
        return;
      }
      if (!visit) localConversationStartedRef.current = true;

      const userMsg: Message = {
        id: `user-${++nextId.current}`,
        role: 'user',
        content: sellerQuestion ?? trimmed,
        timestamp: Date.now(),
      };
      setMessages((prev) => [...prev, userMsg]);

      const assistantId = `assistant-${++nextId.current}`;
      setMessages((prev) => [
        ...prev,
        { id: assistantId, role: 'assistant', content: '', timestamp: Date.now() },
      ]);
      setIsStreaming(true);

      const signedOutGatewayHelp = !user && (contextPath === '/aim-data' || contextPath === '/support');
      const sentFromSignedOutPricing = !user && !token && pathname === '/pricing';

      const controller = new AbortController();
      abortRef.current = controller;
      const gatewayOwner = authSessionOwner();
      const currentLocators = gatewayLocators.current;
      const locators = privateOwner && currentLocators?.owner === gatewayOwner && currentLocators.userId === privateOwner &&
        currentLocators.path === pathname && isGatewayOnboardingQuestion(trimmed) ? currentLocators : null;
      if (locators) {
        privateGatewayConversation.current = locators.userId;
        gatewayTurn.current = controller;
      }
      let readingStream = false;
      let privateReply = false;
      let listingOutcome: AnonymousSafeOutcome | undefined;
      let listingAnswer = '';
      let listingRevision: string | undefined;
      let listingStreamFailed = false;
      let listingRestricted = false;
      let listingTerminal = false;
      const gatewayError = 'We could not check your gateway. Open the setup checklist and try again.';
      function updateListingTurn(update: Partial<Message>) {
        setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, ...update } : m));
      }
      function showListingOutcome(outcome: AnonymousSafeOutcome) {
        listingOutcome = outcome;
        updateListingTurn({
          content: resources.safeOutcomes[outcome], safeOutcome: outcome, listingFailure: undefined,
          factRevisionSet: undefined,
          sellerQuestion: !privateReply && !listingRestricted && isListingSellerFallback(outcome) ? sellerQuestion : undefined,
        });
      }
      function assertCurrentTurn() {
        if (visit && (controller.signal.aborted || !visit.current())) {
          throw new DOMException('Listing conversation ended', 'AbortError');
        }
        const current = useAuthStore.getState();
        if (locators && (controller.signal.aborted || gatewayOwner !== authSessionOwner() ||
            reportPathRef.current !== pathname ||
            current.user?.id !== locators.userId || !current.token)) {
          throw new DOMException('Gateway conversation ended', 'AbortError');
        }
      }
      async function ensureTurnSession() {
        if (visit) {
          if (visit.sessionId) return visit.sessionId;
          const session = await createAnonymousSession({ signal: controller.signal });
          assertCurrentTurn();
          visit.sessionId = session;
          return session;
        }
        if (!locators) return ensureSession();
        if (gatewaySession.current) return gatewaySession.current;
        const privateSession = await createAnonymousSession({ signal: controller.signal });
        assertCurrentTurn();
        gatewaySession.current = privateSession;
        return privateSession;
      }

      try {
        const sessionId = await ensureTurnSession();
        assertCurrentTurn();
        const context: AnonymousMessagePayload['context'] = locators?.context ??
          (gatewayPath ? gatewayChatContext() : { page: contextPath });
        if (listingMatch) context.listing_id = visit?.scope.listingId ?? listingMatch[1];

        const bodyPayload: AnonymousMessagePayload = {
          session_id: sessionId,
          message: trimmed,
          context,
          locale,
          stream: true,
        };

        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const bearer = (visit || locators) ? useAuthStore.getState().token : token;
        if (bearer) headers['Authorization'] = `Bearer ${bearer}`;

        let res = await sendAnonymousMessage(bodyPayload, {
          headers,
          signal: controller.signal,
          gatewaySellerId: locators?.userId,
        });

        assertCurrentTurn();
        if (res.status === 404 && locators) gatewaySession.current = null;
        if (res.status === 404 && !locators) {
          if (visit) visit.sessionId = undefined;
          else {
            if (sessionIdRef.current === sessionId) sessionIdRef.current = null;
            if (sessionStorage.getItem(SESSION_KEY) === sessionId) sessionStorage.removeItem(SESSION_KEY);
          }
          const replacementSessionId = await ensureTurnSession();
          assertCurrentTurn();
          res = await sendAnonymousMessage({
            ...bodyPayload,
            session_id: replacementSessionId,
          }, {
            headers,
            signal: controller.signal,
          });
        }

        assertCurrentTurn();
        if (visit && !res.ok && res.status !== 422) {
          const refused = await res.json().catch(() => null);
          assertCurrentTurn();
          const code = refused?.detail?.error;
          const outcome = isAnonymousSafeOutcome(code) ? code
            : res.status === 429 && refused?.detail?.dimension !== 'turn_input' ? 'rate_limited'
            : res.status === 413 || res.status === 429 ? 'message_too_long'
            : res.status === 403 || res.status === 503 || code === 'surface_unavailable' ? 'surface_disabled'
            : undefined;
          if (outcome) {
            showListingOutcome(outcome);
            return;
          }
        }
        listingRestricted = Boolean(visit && res.status >= 400 && res.status < 500 && res.status !== 408);
        if (res.status === 422) {
          const validationBody = await res.json().catch(() => null);
          assertCurrentTurn();
          const messageTooLong = Array.isArray(validationBody?.detail) &&
            validationBody.detail.some((issue: unknown) => {
              if (!issue || typeof issue !== 'object') return false;
              const { loc, type } = issue as { loc?: unknown; type?: unknown };
              return Array.isArray(loc) && loc.at(-1) === 'message' && type === 'string_too_long';
            });
          if (messageTooLong) {
            setMessages((prev) => prev.map((m) => m.id === assistantId
              ? { ...m, content: resources.safeOutcomes.message_too_long, safeOutcome: 'message_too_long', showAimDataSetupGuide }
              : m));
            return;
          }
        }

        if (res.status === 429) {
          const limitBody = await res.json().catch(() => null);
          const limitOutcome = limitBody?.detail?.dimension === 'turn_input'
            ? 'message_too_long' : 'rate_limited';
          const limitContent = resources.safeOutcomes[limitOutcome];
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? {
                    ...m,
                    content: limitContent,
                    safeOutcome: limitOutcome,
                    showAimDataSetupGuide,
                  }
                : m
            )
          );
          setIsStreaming(false);
          return;
        }

        if (res.status === 503 && anonymousSurfaceActive) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === assistantId
                ? { ...m, content: resources.safeOutcomes.surface_disabled, safeOutcome: 'surface_disabled' }
                : m
            )
          );
          setAnonymousStatus({ pathname, available: false });
          return;
        }

        if (!res.ok || !res.body) throw new Error('Stream request failed');

        try {
          readingStream = true;
          await readAnonymousMessageStream(res.body, (evt, eventName) => {
            if (visit) {
              if (!visit.current()) return;
              const type = eventName ?? evt.type;
              const cards = extractTicketStatusCards(evt);
              if (type === 'gateway_onboarding' || isTicketStatusEvent(evt, eventName) || cards) {
                privateReply = true;
                updateListingTurn({ sellerQuestion: undefined, ...(cards && { ticketStatusCards: cards }) });
              }
              if (controller.signal.aborted) return;
              if (type === 'safe_failure' || type === 'done' || type === 'error') {
                const outcome = evt.outcome;
                if (isAnonymousSafeOutcome(outcome)) {
                  if (!isListingSellerFallback(outcome)) listingRestricted = true;
                  showListingOutcome(listingOutcome === 'answer_unverified' ? listingOutcome : outcome);
                  return;
                }
                if (type === 'safe_failure' || (outcome !== undefined && outcome !== 'answer')) {
                  listingRestricted = true;
                  updateListingTurn({ sellerQuestion: undefined });
                }
              }
              if (listingOutcome || listingTerminal) return;
              if (type === 'error' || evt.error) {
                listingStreamFailed = true;
              } else if (type === 'done') {
                listingTerminal = evt.outcome === 'answer' && Boolean(listingAnswer.trim()) && !listingStreamFailed && !listingRestricted;
                if (listingTerminal) {
                  updateListingTurn({ content: listingAnswer, factRevisionSet: listingRevision,
                    sellerQuestion: privateReply ? undefined : sellerQuestion });
                }
              } else if (!listingStreamFailed && type === 'answer' && typeof evt.text === 'string') {
                listingAnswer = evt.text;
                listingRevision = typeof evt.source_revision_set === 'string' ? evt.source_revision_set : undefined;
              } else if (!listingStreamFailed && (type === 'delta' || !type)) {
                const delta = evt.text ?? evt.chunk;
                if (typeof delta === 'string') listingAnswer += delta;
              }
              return;
            }
            if (controller.signal.aborted) return;
            assertCurrentTurn();
            const type = listingMatch ? eventName ?? evt.type : evt.type;
            if (type === 'gateway_onboarding') {
              privateReply = true;
              return;
            }
            if (type === 'answer' && typeof evt.text === 'string') {
              const step = evt.next_step;
              const nextStep = isAnonymousNextStep(step) &&
                (anonymousSurfaceActive || (signedOutGatewayHelp && step.action === 'view_aim_data'))
                ? step : undefined;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId && !(listingMatch && m.safeOutcome)
                    ? {
                        ...m,
                        content: evt.text as string,
                        nextStep,
                        factRevisionSet:
                          typeof evt.source_revision_set === 'string'
                            ? evt.source_revision_set
                            : undefined,
                      }
                    : m
                )
              );
              return;
            }
            if (privateReply) return;

            if ((type === 'safe_failure' || (listingMatch && type === 'done')) && isAnonymousSafeOutcome(evt.outcome)) {
              const outcome = evt.outcome;
              const fallback = resources.safeOutcomes[outcome];
              const step = evt.next_step;
              const nextStep = outcome === 'no_matches' && anonymousSurfaceActive
                && isAnonymousNextStep(step) && step.action === 'post_request' && readRequestPrefillTarget(step.url)
                ? step : undefined;
              const fallbackDestinations = !nextStep && contextPath === '/' ? anonymousFallbackDestinations(evt) : undefined;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId && !(listingMatch && m.safeOutcome === 'answer_unverified')
                    ? {
                        ...m,
                        content: !listingMatch && !nextStep && !signedOutGatewayHelp && !fallbackDestinations && typeof evt.text === 'string' && evt.text ? evt.text : fallback,
                        safeOutcome: outcome,
                        factRevisionSet: listingMatch ? undefined : m.factRevisionSet,
                        nextStep,
                        pricingRecoveryEligible: sentFromSignedOutPricing &&
                          (outcome === 'answer_unverified' || outcome === 'retrieval_unavailable'),
                        fallbackDestinations,
                        showAimDataSetupGuide,
                        listingFailure: undefined,
                      }
                    : m
                )
              );
              return;
            }

            // Delta content: support both {"text":"..."} and {"type":"delta","chunk":"..."}
            const delta = evt.text ?? (type === 'delta' ? evt.chunk : undefined);
            if (typeof delta === 'string' && delta) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId && !(listingMatch && m.safeOutcome) ? { ...m, content: m.content + delta } : m
                )
              );
            }

            // Error: support both {"error":"..."} and {"type":"error","message":"..."}
            const error = evt.error ?? (evt.type === 'error' ? evt.message : undefined);
            if (typeof error === 'string' && error) {
              setMessages((prev) =>
                prev.map((m) => {
                  if (m.id !== assistantId || ((listingMatch || signedOutGatewayHelp) && m.safeOutcome)) return m;
                  if (signedOutGatewayHelp) {
                    if (m.factRevisionSet || m.nextStep) return m;
                    return { ...m, content: resources.genericError, showAimDataSetupGuide };
                  }
                  return listingMatch ? { ...m, listingFailure: 'error' } : { ...m, content: error };
                })
              );
            }

            // Field proposal from wizard tools
            if (evt.type === 'field_proposal' && typeof evt.field === 'string') {
              onFieldProposalRef.current?.({
                field: evt.field,
                value: typeof evt.value === 'string' ? evt.value : '',
                reasoning: typeof evt.reasoning === 'string' ? evt.reasoning : '',
              });
            }

            // Batch proposal from wizard tools
            if (evt.type === 'batch_proposal' && Array.isArray(evt.proposals)) {
              onBatchProposalRef.current?.(
                evt.proposals
                  .filter((proposal): proposal is Record<string, unknown> => (
                    typeof proposal === 'object' && proposal !== null
                  ))
                  .map((proposal) => ({
                    field: typeof proposal.field === 'string' ? proposal.field : '',
                    value: typeof proposal.value === 'string' ? proposal.value : '',
                    reasoning: typeof proposal.reasoning === 'string' ? proposal.reasoning : '',
                  }))
              );
            }

            const ticketStatusCards = extractTicketStatusCards(evt as Record<string, any>);
            if (ticketStatusCards) {
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId
                    ? {
                        ...m,
                        ticketStatusCards: [
                          ...(m.ticketStatusCards ?? []),
                          ...ticketStatusCards,
                        ],
                      }
                    : m
                )
              );
            }
          }, undefined, controller.signal);
          if (visit) {
            assertCurrentTurn();
            if (!listingOutcome && !listingTerminal) {
              updateListingTurn({
                listingFailure: 'error',
                sellerQuestion: privateReply || listingRestricted ? undefined : sellerQuestion,
              });
            }
          } else if ((listingMatch || signedOutGatewayHelp || gatewayPath || locators) && !controller.signal.aborted) {
            setMessages((prev) => prev.map((m) => {
              if (m.id !== assistantId || m.content.trim() || m.ticketStatusCards?.length || m.nextStep) return m;
              if (privateReply) return { ...m, content: gatewayError };
              return listingMatch
                ? { ...m, listingFailure: 'error' }
                : { ...m, content: resources.genericError, showAimDataSetupGuide };
            }));
          }
        } catch (readErr) {
          // On timeout, abort the request so the connection is torn down
          if (readErr instanceof Error && readErr.message === 'Stream read timeout') {
            controller.abort();
          }
          throw readErr;
        }
      } catch (err: any) {
        const failure = err?.message === 'Stream read timeout' ? 'timeout' : 'error';
        if (visit) {
          if (visit.current() && !listingOutcome && !listingTerminal) {
            if (err?.name === 'AbortError') {
              setMessages(prev => prev.filter(m => m.id !== assistantId || m.ticketStatusCards?.length));
            } else {
              updateListingTurn({ listingFailure: failure,
                sellerQuestion: privateReply || listingRestricted ? undefined : sellerQuestion });
            }
          }
        } else if (err?.name !== 'AbortError') {
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== assistantId || m.safeOutcome) return m;
              if (privateReply || (locators && !readingStream)) return m.content.trim()
                ? m
                : { ...m, content: gatewayError };
              if (listingMatch) return { ...m, listingFailure: failure };
              if (signedOutGatewayHelp && (m.factRevisionSet || m.nextStep)) return m;
              return m.content.trim()
                ? { ...m, failureNotice: resources.genericError, showAimDataSetupGuide }
                : { ...m, content: resources.genericError, showAimDataSetupGuide };
            })
          );
        }
      } finally {
        if (abortRef.current === controller) {
          setIsStreaming(false);
          abortRef.current = null;
        }
        if (gatewayTurn.current === controller) gatewayTurn.current = null;
      }
    },
    [anonymousAvailable, anonymousSurfaceActive, ensureSession, isStreaming, locale, pathname, contextPath, token, user, leaveReportIssue, gatewayPath, privateOwner]
  );

  const open = useCallback(() => {
    returnFocusRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setIsOpen(true);
  }, []);
  const close = useCallback(() => {
    setIsOpen(false);
    abortRef.current?.abort();
    const path = reportPathRef.current;
    const target = returnFocusRef.current;
    requestAnimationFrame(() => {
      if (path !== reportPathRef.current) return;
      if (target?.isConnected) target.focus();
      else if (target?.id) document.getElementById(target.id)?.focus();
    });
  }, []);
  const toggle = useCallback(() => {
    if (isOpen) close();
    else open();
  }, [close, isOpen, open]);

  return (
    <AllAIContext.Provider
      value={{
        registerGatewayLocators, supportSession, openSupportConversation, leaveSupportConversation,
        reportSession, openReportIssue, leaveReportIssue, separateViewReport, previousReports, selectReport,
        listingVisit, registerPublicListing,
        isOpen, open, close, toggle, messages, isStreaming, sendMessage, page: contextPath,
        isSignedIn: Boolean(user), locale, setLocale, anonymousSurfaceActive, anonymousAvailable,
        onFieldProposal: onFieldProposalState, setOnFieldProposal,
        onBatchProposal: onBatchProposalState, setOnBatchProposal,
        formSnapshotGetter: formSnapshotGetterState, setFormSnapshotGetter,
      }}
    >
      <AllAISupportBridge.Provider value={{ openSupportConversation }}>{children}</AllAISupportBridge.Provider>
    </AllAIContext.Provider>
  );
}
