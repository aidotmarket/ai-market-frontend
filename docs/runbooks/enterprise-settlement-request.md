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

- **Submit** requires a review object fetched for this listing and account,
  plus `confirmed: true`. It returns any stored or uncertain attempt instead of
  making a new key. It rereads buyer eligibility, then writes the record and
  verifies the permission is disarmed before the POST. It never POSTs on a
  lookup alone.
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
  keep the attempt and return `retryAfter`.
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
  or listing changes, or on unmount. Abort the `signal` on departure.
- Call the explicit cleanup from the existing lifecycle without adding
  listeners: `clearEnterpriseAttemptsOnLogout()` on explicit logout, and
  `retireEnterpriseAttemptsForAccount(accountId)` when a different account is
  established. Same-account refresh or re-authentication after expiry keeps the
  attempt.
- For sign-in, use the landed `listingLoginContinuationHref` from #547
  (`docs/runbooks/customer-request-auth.md`). Restore after authenticating the
  same owner, and never auto-submit or auto-retry.
- Keep pre-auth form state out of storage. Selecting a rail is not an attempt.
- Use the AC7 copy and accessible status. The UI tests are the proposed
  `app/listings/[slug]/enterprise-settlement-request.test.tsx` plus the
  existing listing/USDC/purchase-panel suites.

## Tests (Vitest/jsdom, no browser)

`lib/enterprise-settlement.test.ts`, `lib/enterprise-settlement-api.test.ts`,
`lib/enterprise-settlement-attempts.test.ts`, `lib/enterprise-settlement-flow.test.ts`.
