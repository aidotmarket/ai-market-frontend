import { isInquiryCommandId } from '@/api/inquiry-reply-command';
import { subscribeAuthSessionOwner } from '@/lib/auth-session-owner';
import { authSessionIdentity, useAuthStore } from '@/store/auth';

const STORAGE_KEY = 'inquiry-reply-commands:v1';

type ReplyCheckpoint = { inquiryId: string; commandKey: string };
type Visit = { actor: string; replies: ReplyCheckpoint[] };

function readVisit(): Visit | null {
  const value = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Visit | null;
  if (!value || !isInquiryCommandId(value.actor) || !Array.isArray(value.replies)) return null;
  return { actor: value.actor, replies: value.replies.filter((entry) =>
    entry && isInquiryCommandId(entry.inquiryId) && isInquiryCommandId(entry.commandKey)) };
}

function clearVisit() {
  try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* Tab storage can be unavailable. */ }
}

let observing = false;
function observeVisit() {
  if (observing) return;
  observing = true;
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (navigation && navigation.type !== 'reload') clearVisit();
  // Continue observing after the inquiry route unmounts. Refresh-token
  // rotation keeps the actor and does not emit a session ownership change.
  subscribeAuthSessionOwner(clearVisit);
  useAuthStore.subscribe((state, previous) => {
    const actor = authSessionIdentity(state);
    if (authSessionIdentity(previous) && authSessionIdentity(previous) !== actor) clearVisit();
  });
}

export function readReplyCheckpoint(actor: string, inquiryId: string): string | null {
  observeVisit();
  try {
    const visit = readVisit();
    if (visit?.actor === actor) return visit.replies.find((reply) => reply.inquiryId === inquiryId)?.commandKey ?? null;
    clearVisit();
  } catch { /* No recoverable checkpoint. */ }
  return null;
}

export function saveReplyCheckpoint(actor: string, inquiryId: string, commandKey: string): boolean {
  observeVisit();
  if (![actor, inquiryId, commandKey].every(isInquiryCommandId)) return false;
  try {
    const visit = readVisit();
    const replies = visit?.actor === actor ? visit.replies : [];
    if (replies.some((reply) => reply.inquiryId === inquiryId)) return false;
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ actor, replies: [...replies, { inquiryId, commandKey }] }));
    return true;
  } catch {
    return false;
  }
}

export function finishReplyCheckpoint(actor: string, inquiryId: string, commandKey: string) {
  try {
    const visit = readVisit();
    if (visit?.actor !== actor) return;
    const replies = visit.replies.filter((reply) => reply.inquiryId !== inquiryId || reply.commandKey !== commandKey);
    if (replies.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ actor, replies }));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch { /* Keep any remaining checkpoint recoverable. */ }
}
