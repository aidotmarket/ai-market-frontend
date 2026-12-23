import { gatewayChatContext, isGatewayContextPage } from '@/types/sellerGateway';
import type { AnonymousAllAILocale } from '@/lib/i18n/anonymous-allai';
import { useAuthStore } from '@/store/auth';
import { authSessionOwner } from '@/lib/auth-session-owner';
import { getCapabilities } from './capabilities';
import { getPairingCapabilities } from './sellerGateways';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';

export const ANONYMOUS_SESSION_URL = `${API_URL}/api/allai/support/anonymous/session`;
export const ANONYMOUS_MESSAGE_URL = `${API_URL}/api/allai/support/anonymous/message`;
export const ANONYMOUS_STATUS_URL = `${API_URL}/api/allai/support/anonymous/status`;

export interface AnonymousPageContext {
  page: string;
  listing_id?: string;
  referrer?: string;
  gateway_id?: string;
  attempt_id?: string;
}

export interface AnonymousMessagePayload {
  session_id: string;
  message: string;
  context: AnonymousPageContext;
  locale?: AnonymousAllAILocale;
  stream: true;
}

export type AnonymousChatEvent = Record<string, unknown>;

const TICKET_STATUS_EVENT = 'ticket_status_cards';

export function isTicketStatusEvent(event: AnonymousChatEvent, name?: string): boolean {
  return name === TICKET_STATUS_EVENT || name === 'ticket_status'
    || event.type === TICKET_STATUS_EVENT || event.type === 'ticket_status'
    || 'ticket_status_cards' in event
    || [event.data, event.payload, event.result].some(value =>
      value !== null && typeof value === 'object' && 'ticket_status_cards' in value);
}

export interface AnonymousChatStatus {
  available: boolean;
  reason: string;
  supported_locales: AnonymousAllAILocale[];
  cache_seconds: number;
}

function topic(words: string, chinese: string): RegExp {
  // Match Python's Unicode word boundaries. Chinese terms can be adjacent to other Han characters.
  return new RegExp(String.raw`(?<![\p{L}\p{N}_])(?:${words})(?![\p{L}\p{N}_])|(?:${chinese})`, 'iu');
}

// Keep locator admission aligned with gateway_question in anonymous_chat_gateway.py.
const marketplaceTopic = topic(
  'datasets?|samples?|orders?|purchased|bought|conjuntos? de datos|muestras?',
  '数据集|样本|订单',
);
const accountTopic = topic(
  'api[- ]?keys?|api[- ]?tokens?|access tokens?|tickets?|banks?|payouts?|tax(?:es)?|' +
  'subscriptions?|two[- ]factor|2fa|passwords?|billing|invoices?|refunds?|disputes?|' +
  'humans?|payments?|stripe|marketplace (?:account|setup|status)|cuenta bancaria|' +
  'entradas? de soporte|impuestos?|suscripci[oó]n|dos factores|contraseñas?|facturas?|' +
  'facturaci[oó]n|reembolsos?|disputas?|pagos?',
  String.raw`API\s*(?:密钥|令牌)|访问令牌|工单|银行|打款|税表|订阅|双因素|两步验证|密码|账单|发票|退款|纠纷|人工客服|付款`,
);
const explicitGateway = topic(
  'gateways?|puertas? de enlace|pairing codes?|pre[- ]?flight|egress|corporate network|' +
  'red corporativa|install(?:ation)? kits?|kit de instalaci[oó]n|cloudflare tunnels?',
  String.raw`网关|配对码|预检|出口流量|企业网络|安装包|Cloudflare\s*隧道`,
);
const gatewayTopic = topic(
  'onboarding|pair(?:ing|ed)?|doors?|public https|isolation|canar(?:y|ies)|' +
  'docker|wsl2?|tunnels?|cloudflare|trycloudflare|checklists?|connectors?|' +
  'selected files|file selection|files? to list|list(?:ing)? (?:my )?files|' +
  'pinned (?:hash|format)|synthetic check|identity acknowledgement|' +
  'puertas?|emparej(?:ar|ado|amiento)|egreso|aislamiento|t[uú]nel(?:es)?|' +
  'https p[uú]blico|listas? de (?:comprobaci[oó]n|verificaci[oó]n)|conectores?|archivos seleccionados',
  String.raw`配对|端口|HTTPS\s*入口|隔离|隧道|清单|连接器|已选文件|身份确认`,
);

export function isGatewayOnboardingQuestion(message: string): boolean {
  return !accountTopic.test(message) &&
    (explicitGateway.test(message) || (!marketplaceTopic.test(message) && gatewayTopic.test(message)));
}

export async function getAnonymousChatStatus(): Promise<AnonymousChatStatus> {
  const response = await fetch(ANONYMOUS_STATUS_URL, { cache: 'no-store' });
  if (!response.ok) throw new Error('Anonymous allAI status is unavailable');
  return response.json() as Promise<AnonymousChatStatus>;
}

export async function createAnonymousSession(
  options: { signal?: AbortSignal } = {}
): Promise<string> {
  const response = await fetch(ANONYMOUS_SESSION_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
    signal: options.signal,
  });

  if (!response.ok) throw new Error('Failed to create session');

  const data = await response.json() as { session_id?: unknown };
  if (typeof data.session_id !== 'string' || !data.session_id) {
    throw new Error('Anonymous session response did not include a session id');
  }

  return data.session_id;
}

export async function sendAnonymousMessage(
  payload: AnonymousMessagePayload,
  options: { headers?: Record<string, string>; signal?: AbortSignal; gatewaySellerId?: string } = {}
): Promise<Response> {
  let headers = options.headers ?? { 'Content-Type': 'application/json' };
  const { page, gateway_id, attempt_id, listing_id } = payload.context;
  const { user, token } = useAuthStore.getState();
  const gatewayPage = isGatewayContextPage(page);
  const privateTurn = options.gatewaySellerId && isGatewayOnboardingQuestion(payload.message);
  if (privateTurn) {
    const owner = authSessionOwner();
    const bearer = Object.entries(headers).find(([key]) => key.toLowerCase() === 'authorization');
    if (!gatewayPage || user?.id !== options.gatewaySellerId || !token || bearer?.[1] !== `Bearer ${token}` || options.signal?.aborted) {
      throw new DOMException('Gateway conversation ended', 'AbortError');
    }
    // Accounts can gain seller capability without changing their original role.
    const [{ seller: capability }, pairing] = await Promise.all([
      getCapabilities(), getPairingCapabilities(options.signal),
    ]);
    const current = useAuthStore.getState();
    if (owner !== authSessionOwner() || current.user?.id !== options.gatewaySellerId || !current.token || options.signal?.aborted) {
      throw new DOMException('Gateway conversation ended', 'AbortError');
    }
    if (!pairing.onboarding_enabled || (capability.effective_status !== 'active' && capability.effective_status !== 'provisioning')) {
      throw new Error('Seller gateway access is unavailable');
    }
    if (current.token !== token) {
      headers = { ...headers, [bearer[0]]: `Bearer ${current.token}` };
    }
  }
  const context = gatewayPage
    ? privateTurn ? gatewayChatContext(gateway_id, attempt_id, listing_id) : { page: '/dashboard' }
    : { page: /^\/dashboard\/listings\/[^/]+\/edit\/?$/.test(page) ? '/dashboard/listings' : page,
      ...(page.startsWith('/listings/') && typeof listing_id === 'string' ? { listing_id } : {}) };
  return fetch(ANONYMOUS_MESSAGE_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ session_id: payload.session_id, message: payload.message, context, locale: payload.locale, stream: payload.stream }),
    signal: options.signal,
    cache: 'no-store',
  });
}

export async function readAnonymousMessageStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: AnonymousChatEvent, eventName?: string) => void,
  readTimeoutMs = 30_000,
  signal?: AbortSignal,
  strict?: { maxBytes: number; isCurrent: () => boolean }
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: Boolean(strict) });
  let buffer = '';
  let eventName = '';
  let incompleteTicketHeader = false;
  let bytes = 0;
  let payload: AnonymousChatEvent | undefined;

  function invalidFrame(): never {
    throw new Error('Invalid listing question stream');
  }

  function readStrictLine(line: string) {
    if (!line) {
      if (!eventName || !payload || !strict!.isCurrent()) invalidFrame();
      onEvent(payload, eventName);
      eventName = '';
      payload = undefined;
    } else if (!eventName && /^event: [a-z_]+$/.test(line)) {
      eventName = line.slice(7);
    } else if (eventName && !payload && line.startsWith('data: ')) {
      const value: unknown = JSON.parse(line.slice(6));
      if (!value || typeof value !== 'object' || Array.isArray(value)) invalidFrame();
      payload = value as AnonymousChatEvent;
    } else {
      invalidFrame();
    }
  }

  function reportBufferedTicketStatus() {
    const line = buffer.trimEnd();
    buffer = '';
    // The final line may end anywhere in the field or name. Report only
    // the privacy marker and leave the incomplete event undispatched.
    const matches = line.startsWith('event:')
      ? TICKET_STATUS_EVENT.startsWith(line.slice(6).trimStart())
      : 'event:'.startsWith(line);
    if (line && matches) onEvent({ type: TICKET_STATUS_EVENT }, TICKET_STATUS_EVENT);
  }

  // An owner can retire the attempt immediately after calling abort().
  if (!strict) signal?.addEventListener('abort', reportBufferedTicketStatus, { once: true });
  try {
    while (true) {
      if (strict) {
        signal?.throwIfAborted();
        if (!strict.isCurrent()) invalidFrame();
      }
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      let handleAbort: (() => void) | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error('Stream read timeout')), readTimeoutMs);
      });
      const readPromises: Promise<ReadableStreamReadResult<Uint8Array>>[] = [
        reader.read(),
        timeoutPromise,
      ];
      if (signal) {
        const abortPromise = new Promise<never>((_, reject) => {
          handleAbort = () => reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException('The operation was aborted.', 'AbortError')
          );

          if (signal.aborted) {
            handleAbort();
          } else {
            signal.addEventListener('abort', handleAbort, { once: true });
          }
        });
        readPromises.push(abortPromise);
      }

      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await Promise.race(readPromises);
      } finally {
        if (timeoutId) clearTimeout(timeoutId);
        if (handleAbort) signal?.removeEventListener('abort', handleAbort);
      }

      if (strict) {
        signal?.throwIfAborted();
        if (!strict.isCurrent()) invalidFrame();
        if (result.done) {
          if (decoder.decode() || buffer || eventName) invalidFrame();
          break;
        }
        bytes += result.value.byteLength;
        if (bytes > strict.maxBytes) invalidFrame();
      }
      if (result.done) break;

      buffer += decoder.decode(result.value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (strict) {
          readStrictLine(line.replace(/\r$/, ''));
          continue;
        }
        if (!line.trim()) {
          eventName = '';
          incompleteTicketHeader = false;
        }
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
          incompleteTicketHeader = eventName.startsWith('ticket_') && eventName !== 'ticket_status'
            && eventName !== TICKET_STATUS_EVENT && TICKET_STATUS_EVENT.startsWith(eventName);
          // A ticket-status turn is private even if its data is malformed or never arrives.
          if (eventName === TICKET_STATUS_EVENT || eventName === 'ticket_status' || incompleteTicketHeader) {
            onEvent({ type: TICKET_STATUS_EVENT }, TICKET_STATUS_EVENT);
          }
        }
        if (incompleteTicketHeader || !line.startsWith('data: ')) continue;
        const raw = line.slice(6).trim();
        if (!raw) continue;

        if (eventName === 'gateway_onboarding') {
          onEvent({ type: eventName });
          continue;
        }

        try {
          const event = JSON.parse(raw) as AnonymousChatEvent | null;
          if (event && typeof event === 'object') onEvent(event, eventName || undefined);
        } catch (error) {
          if (error instanceof SyntaxError) continue;
          throw error;
        }
      }
    }
  } finally {
    try {
      signal?.removeEventListener('abort', reportBufferedTicketStatus);
      if (!strict) reportBufferedTicketStatus();
    } finally {
      try {
        const cancellation = reader.cancel();
        if (strict) void cancellation.catch(() => undefined);
        else await cancellation;
      } catch {
        // The stream may already be closed.
      }
      reader.releaseLock();
    }
  }
}
