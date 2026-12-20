# Enterprise Wire / Escrow.com request control

S2195 I3 AC7 (Gate 2 Chunk 4). A secondary **Request Enterprise Wire / Escrow.com**
control sits after the USDC request in the listing price card
(`app/listings/[slug]/page.tsx`, `components/EnterpriseSettlementRequest.tsx`).
It records a buyer's payment preference for a human, mediated follow-up. It does
not reserve, price, contact, pay or accept a licence.

## Switch

`NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED` defaults to `false` and is
inlined at build. Only the literal `true` enables the control. With it off the page
mounts nothing, reads no storage and sends neither route request. Changing it
requires a rebuild and redeploy. For rollback, disable the backend
`ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED` first, then rebuild the frontend with the
flag off. Older assets then receive the backend's generic `404`, which the control
shows as unavailable while keeping any unconfirmed attempt.

## Display gate (advisory)

The page mounts the control only with the USDC safeguards (no pending seller terms,
hidden panel or purchase hold), plus an explicitly `purchasable: true` ordinary
listing, a verifiable licence, `one_time` USD pricing of at least $10,000.00 in
whole cents, known non-reference fulfilment, no free, covered (`public_fields`),
buyer-approval or generated-sample projection and no synthetic harness traffic.
After auth hydration, signed-in buyers also need a successful non-owner
ownership lookup and an order lookup with no order for the listing outside
`cancelled`/`refunded`. Lookup failure hides the entry. The server review and
write decide eligibility for every submission.

## Contract and session

`GET` and `POST /api/v1/listings/{listing_id}/enterprise-settlement-request`, as
deployed dark by the backend. Both send the current native bearer with its derived
`X-CSRF-Token` (`lib/session-csrf.ts`), `credentials: include`, `no-store` and no
shared-client refresh or replay. The review always shows the server's current
active version, whatever version a deep link or the selector shows. `POST` sends
one UUIDv4 `Idempotency-Key` header and exactly `rail`, `review_revision`,
`currency`, `price_cents` and `confirmed: true`. Nothing is placed in a URL query.
Only a validated `200`/`201` receipt (`request_id`, `ESR-` reference,
`status: received`) shows **Request received** with the reference.

Signed-out viewers go to `/login?redirect=/listings/{slug}`. After sign-in they
must review and confirm again; nothing is submitted automatically.

## Attempt persistence and recovery

Before each `POST`, the control writes the immutable attempt (listing UUID, key,
rail, revision, currency, cents) to `sessionStorage` under
`aim.enterprise-settlement.v1:{listing}:{account}`. It holds no token, contact or
receipt. If that write fails, nothing is sent. Results arriving after a listing,
account or page-session owner change are ignored. Logout or an account change clears the
tab's attempts. A signed-in mount drops attempts stored for other accounts.

| Outcome | Attempt | Buyer action |
| --- | --- | --- |
| Valid receipt | Cleared | None |
| Network loss, timeout, malformed `2xx`, unexpected status | Kept | Retry the same key or contact support |
| `429`, `503`, `404` (shutdown/visibility) | Kept | Retry the same key or contact support |
| `401`/`403` | Kept | Sign in to the same account, then retry |
| `409 idempotency_conflict` | Kept | Contact support; no retry or new submission |
| `409 listing_changed` / `listing_ineligible` | Cleared | Fresh review, new confirmation, new key |
| `422` on a first send / on a retry | Cleared / Kept | Fresh review / retry or support |

A reload with an unconfirmed attempt for the same account restores it and waits
for an explicit retry. Support reconciliation runs through authenticated support
with the buyer's identity (`/support`, no identifiers in the link).

## Validation

Static checks only in the build job; Athena runs the Vitest/jsdom selection:

```sh
rtk proxy env NODE_OPTIONS=--no-experimental-webstorage npx vitest run \
  'app/listings/[slug]/enterprise-settlement-request.test.tsx' \
  'app/listings/[slug]/page.test.tsx' 'app/listings/[slug]/usdc-request.test.tsx' \
  components/ListingPurchasePanel.test.tsx
```
