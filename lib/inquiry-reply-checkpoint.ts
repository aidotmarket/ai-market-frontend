import { UUID } from '@/lib/publicPresentation';

const STORAGE_KEY = 'inquiry-reply-commands:v1';

type ReplyCheckpoint = { inquiryId: string; commandKey: string };
type Visit = { actor: string; replies: ReplyCheckpoint[] };

function readVisit(): Visit | null {
  const saved = sessionStorage.getItem(STORAGE_KEY);
  let value: Visit | null;
  try { value = JSON.parse(saved ?? 'null') as Visit | null; }
  catch { clearVisit(); return null; }
  if (!value || !isInquiryCommandId(value.actor) || !Array.isArray(value.replies)) return null;
  return { actor: value.actor, replies: value.replies.filter((entry) =>
    entry && isInquiryCommandId(entry.inquiryId) && isInquiryCommandId(entry.commandKey)) };
}

function isInquiryCommandId(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function clearVisit() {
  try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* Tab storage can be unavailable. */ }
}

let visitInitialized = false;
function initializeVisit() {
  if (visitInitialized) return;
  visitInitialized = true;
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (navigation?.type === 'navigate') clearVisit();
}

export function retireReplyCheckpoints(previousActor: string | null, actor: string | null) {
  if (previousActor === actor) return;
  if (previousActor) clearVisit();
  else {
    try { if (readVisit()?.actor !== actor) clearVisit(); } catch { /* Tab storage can be unavailable. */ }
  }
}

export function readReplyCheckpoint(actor: string, inquiryId: string): string | null {
  initializeVisit();
  try {
    const visit = readVisit();
    if (visit?.actor === actor) return visit.replies.find((reply) => reply.inquiryId === inquiryId)?.commandKey ?? null;
    clearVisit();
  } catch { /* No recoverable checkpoint. */ }
  return null;
}

export function saveReplyCheckpoint(actor: string, inquiryId: string, commandKey: string): boolean {
  initializeVisit();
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

export function finishReplyCheckpoint(actor: string, inquiryId: string, commandKey: string): boolean {
  try {
    const visit = readVisit();
    if (visit?.actor !== actor) return true;
    const replies = visit.replies.filter((reply) => reply.inquiryId !== inquiryId || reply.commandKey !== commandKey);
    if (replies.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ actor, replies }));
    else sessionStorage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
