# Enterprise Wire / Escrow.com request library (S2199 I3 AC7 prerequisite)

Dormant library for a later listing-only control. The approved spec is runbooks
`specs/BQ-ESCROW-COM-WHITE-GLOVE-AND-INTEGRATION-S2152-GATE2.md` (AC7). The wire
contract follows backend `app/api/v1/endpoints/enterprise_settlement_requests.py`.

## Scope of this change

Nothing mounts, imports or calls these modules yet. They add no UI, store,
global state, shared-client interceptor, listener, background task or API.
Nothing runs on import. `NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED` is
off by default, and only the literal `true` enables it at build time. While it
is off, every function returns `disabled` or `unavailable` and touches no
storage or network, even when called.

| Module | Contract |
| --- | --- |
| `lib/enterprise-settlement.ts` | Pure, server-safe display predicate `enterpriseSettlementDisplayable(listing, {disabledReason, syntheticTraffic})`. It applies the USDC placement holds and availability, plus a one-time USD price of at least $10,000 in exact whole cents (e.g. 134217728.02). It also requires a bound or verified licence, no buyer approval, no covered projection, no test markers, not free and not a sample/reference. It is advisory only. |
| `lib/enterprise-settlement-api.ts` | Explicit native `fetch` only, with the caller's account, bearer and scope. GET review and POST submit use the same path with bearer plus native `X-CSRF-Token`, `no-store`, no cookies and no redirects. Reviews and receipts are validated strictly; a malformed success is `ambiguous`. `readEnterpriseBuyerEligibility` reads strict boolean ownership, then up to 20 pages of `/orders/mine` (100 each). Missing, malformed, partial or failed evidence fails closed. A 401/403 or any other status is reported and never refreshed, replayed or redirected. A readable bearer for another subject is `account_mismatch`; an opaque, incomplete or expired bearer is `credential`. Neither is sent. |
| `lib/enterprise-settlement-attempts.ts` | Same-tab `sessionStorage` per listing and account. It holds the confirmed immutable non-contact attempt and its UUIDv4 key, written only before its POST, plus a separate retry permission. The default is support only. Unreadable, malformed or orphaned state never admits a new key. |
| `lib/enterprise-settlement-flow.ts` | `restoreEnterpriseAttempt`, `submitEnterpriseSettlementRequest` and `retryEnterpriseSettlementRequest`. `isCurrent()` and `signal` are checked before every send and after every await. |

### Outcomes

- **Submit** requires the review object fetched under the same, still-current
  scope generation, plus `confirmed: true`. The review is bound in memory to the
  listing, account and the identity of that scope's `isCurrent` and `signal`;
  no bearer is kept and nothing is stored. A review whose scope has expired,
  been aborted or been replaced (including account A→B→A) is `invalid` under
  any new scope, even for the same account and listing, and once its own scope
  is seen stale it is unbound for good. It returns any stored or uncertain attempt instead of
  making a new key, and that refusal leaves the review unconsumed. It rereads buyer eligibility, then writes the record and
  verifies the permission is disarmed before the POST. It never POSTs on a
  lookup alone.
- **A review is single use.** Once the confirmation is valid and nothing is
  stored, submit consumes the review synchronously, before its first await and
  whatever the outcome (including an eligibility refusal or failure). The same
  review can never authorize overlapping submissions, another POST after a
  receipt, or another POST after a definitive stale response. Every later
  separate intent needs a new server review, an explicit reconfirmation and a
  fresh key. Stored same-key retries are unaffected.
- **Confirmation inputs are captured once.** Submit reads the review, rail and
  `confirmed`, and the scope's listing, account, bearer, `isCurrent` and
  `signal`, once on entry. The persisted attempt and the POST use only those
  captured values, so mutating the caller's confirmation or scope object while
  eligibility is read cannot change the rail, review, account or listing sent.
  `isCurrent()` and `signal` are still checked after every await.
- **`received`** happens only for a validated 200/201 receipt. The record is
  then settled. A later separate intent uses a fresh key.
- **`listing_changed` / `listing_ineligible`** are definitive. Once `cleared`,
  the next attempt needs a fresh review, an affirmative reconfirmation and a
  new key. If the clear was refused, the attempt stays held for support.
- **`support`** (idempotency conflict, or 422) is terminal. The record stays
  disarmed, including after total storage refusal and reload.
- **`ambiguous`** covers network loss, 401, 403, 404, 429, 503, a malformed
  success or an unknown status. An explicit same-key `retry` is offered only if
  the permission reads back armed (`retryable`). Throttling and unavailability
  keep the attempt and return `retryAfter` only when the `Retry-After` header is
  readable. The backend does not expose it through CORS, so a cross-origin
  deployment sees no value; `retryAfter` is optional guidance, never required.
- **Retry** is `retryEnterpriseSettlementRequest(scope, shownAttempt)`. It
  re-reads the stored attempt immediately before sending and compares every
  field (listing, key, rail, review revision, currency, price) with the attempt
  the user was shown. A different key, changed input, `held`, missing or
  unreadable attempt is returned as `stored` with nothing sent, cleared or
  rewritten.
- **Buyer eligibility** validates every `/orders/mine` row as the backend
  `OrderListResponse` defines it (UUID `id` and `listing_id`, known status, no
  other buyer) before skipping unrelated orders. A malformed row on any listing,
  or a duplicate id including a case variant, fails closed as `unavailable`.
- **`stale`** means the scope changed or the call was aborted after sending.
  The response is ignored and the attempt stays held. An interrupted flight
  also restores as `held`. Both are reconciled by authenticated support, using
  the stored `idempotency_key` and the buyer's identity.

## Integration obligations for the next PR (listing UI)

- Mount the control only where `enterpriseSettlementDisplayable` is true, beside
  the USDC placement in `app/listings/[slug]/page.tsx`. Pass the page's
  `purchaseDisabledReason`, and its synthetic-traffic classification if one
  exists.
- Wait for auth hydration. Build the scope from the current store account and
  bearer. `isCurrent` must turn false when the account, bearer, owner generation
  or listing changes, or on unmount, and must never turn true again. Abort the
  `signal` on departure.
- Build a fresh scope for every generation, with a new `isCurrent` closure (for
  example over a generation counter) and a new `AbortController`. Never reuse
  one closure across generations; the library cannot detect A→B→A through a
  closure that reads current again. Fetch a new review under each new scope and
  pass that scope's own review to submit. Rebuilding the scope object within one
  generation is fine as long as `isCurrent` and `signal` are the same.
- Hold a synchronous in-flight guard on the click: disable the control and set
  an in-memory flag in the same event handler, before calling submit or retry,
  and keep it until the returned promise settles. Single-use reviews make a
  double activation of one review harmless, but the guard is still mandatory
  (it also covers retry and keeps the UI honest).
- After `received`, `listing_changed`, `listing_ineligible`, `not_eligible` or
  any `not_sent` following a valid confirmation, discard the review and fetch a
  new one before offering another confirmation. Never resubmit a review object.
- Treat `retryAfter` as optional. If it is missing, show generic wait-and-retry
  copy and do not show a countdown. A countdown needs separately verified
  browser exposure of `Retry-After`.
- Copy for `held`, `stale` and `support` must be honest that the request may or
  may not have been submitted (an interrupted flight, a refused disarm or a 422
  can leave a record when nothing was created). Point the buyer to support with
  the stored reference key, and never claim a request was received.
- Offer retry only for a `pending` attempt the user is shown. Keep the shown
  attempt exactly as returned by restore and pass it to
  `retryEnterpriseSettlementRequest(scope, shownAttempt)` on that explicit
  choice. If the outcome is `stored`, the stored state changed: display the
  returned state and require a new deliberate choice. Never retry automatically
  or substitute the newly read attempt.
- Call the explicit cleanup from the existing lifecycle without adding
  listeners: `clearEnterpriseAttemptsOnLogout()` on explicit logout, and
  `retireEnterpriseAttemptsForAccount(accountId)` when a different account is
  established. Same-account refresh or re-authentication after expiry keeps the
  attempt.
- For sign-in, use the landed `listingLoginContinuationHref` from #547
  (`docs/runbooks/customer-request-auth.md`). Restore after authenticating the
  same owner, and never auto-submit or auto-retry.
- Keep pre-auth form state out of storage. Selecting a rail is not an attempt.
- Keep `NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED` off everywhere.
  No live submission or activation in any environment until the staged proof
  for AC7 has passed.
- Use the AC7 copy and accessible status. The UI tests are the proposed
  `app/listings/[slug]/enterprise-settlement-request.test.tsx` plus the
  existing listing/USDC/purchase-panel suites.

## Tests (Vitest/jsdom, no browser)

`lib/enterprise-settlement.test.ts`, `lib/enterprise-settlement-api.test.ts`,
`lib/enterprise-settlement-attempts.test.ts`, `lib/enterprise-settlement-flow.test.ts`.
