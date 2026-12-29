// Tab storage for the order page "Report a problem" draft. Kept free of
// imports so the auth store can clear it on an explicit sign-out.
export const PROBLEM_DRAFT_PREFIX = 'aim.order-problem-report.v1:';
export const problemDraftKey = (userId: string, orderId: string) => PROBLEM_DRAFT_PREFIX + JSON.stringify([userId, orderId]);

// Advanced by every explicit sign-out. A form mounted before it must not
// write its draft back afterwards (for example from a send still in flight).
let signOutGeneration = 0;
export const problemDraftGeneration = () => signOutGeneration;

// Explicit sign-out only. A lapsed session keeps the draft so the person can
// sign in again in this tab and send it.
export function clearProblemDraftsOnLogout() {
  signOutGeneration += 1;
  try {
    const keys = Array.from({ length: window.sessionStorage.length }, (_, index) => window.sessionStorage.key(index));
    keys.forEach(key => { if (key?.startsWith(PROBLEM_DRAFT_PREFIX)) window.sessionStorage.removeItem(key); });
  } catch { /* storage unavailable: nothing was stored */ }
}
