# Enterprise Wire / Escrow.com request control

S2195 I3 AC7 (Gate 2 Chunk 4). A secondary **Request Enterprise Wire / Escrow.com**
control sits after the USDC request in the listing price card
(`app/listings/[slug]/page.tsx`, `components/EnterpriseSettlementRequest.tsx`).
The async server page calls the display gate from the server-safe pure module
`lib/enterprise-settlement.ts` (switch, gate and shared constants, no client
imports) and imports only the client component's default export for JSX.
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
hidden panel or purchase hold), plus the production public listing shape:
`purchasable: true`, `purchase_hold_reason: null`, `buyer_approval_required: false`,
`is_accessible_for_free: false`, `free: false`, `license_status` absent (licences
off) or `bound`, a verifiable licence, numeric `one_time` pricing (currency absent
or `USD`) of at least $10,000.00 in whole cents, `file_download` or `ai_queryable`
fulfilment (the only types the backend admits), no covered (`public_fields`),
generated-sample or reference projection, no test marker if one is present and no
synthetic harness traffic. Missing or malformed evidence hides the control. The
public listing does not project test classification; the server enforces it.

After auth hydration, signed-in buyers also need a strict ownership lookup
(`getListingOwnership(id, { strict: true })`, which rejects anything but a boolean
`is_owner`; other callers keep the default literal-`true` contract) and a complete
order lookup. `/orders/mine` is read in pages of 100 (`limit`/`offset`, no total)
until a short page, up to 20 pages. Every row needs a UUID `listing_id` and a
string `status`. Any order for the listing outside `cancelled`/`refunded` blocks.
A failed, malformed, oversized or incomplete lookup hides the entry. The server
review and write decide eligibility for every submission.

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
`aim.enterprise-settlement.v1:{listing}:{account}` (`lib/enterprise-settlement-attempts.ts`).
It holds no token, contact or receipt. A new attempt is written only into an empty,
readable slot and verified by reading it back; otherwise nothing is sent. Removal
and the conflict marker first compare the exact stored attempt. Results arriving
after a listing, account or page-session owner change are ignored.

The auth lifecycle (`store/auth.ts`) owns clearing, also after the buyer has left
the listing: explicit logout clears every attempt, and a newly signed-in identity
drops every other account's attempts. Same-account hydration, token refresh and
re-authentication after session expiry keep that account's attempts. With the
switch off these hooks read and clear nothing.

An unreadable or unavailable slot, a malformed or unknown record, or a record that
vanished or changed before a retry is uncertain intent. The control keeps the
record, shows support only and offers neither retry nor a new request.

| Outcome | Attempt | Buyer action |
| --- | --- | --- |
| Valid receipt | Cleared | None |
| Network loss, timeout, malformed `2xx`, unexpected status | Kept | Retry the same key or contact support |
| `429`, `503`, `404` (shutdown/visibility) | Kept | Retry the same key or contact support |
| `401`/`403` | Kept | Sign in to the same account, then retry |
| `409 idempotency_conflict` | Kept, marked `state: conflict` | Contact support; terminal across remount and reload, no retry or new submission |
| `409 listing_changed` / `listing_ineligible` | Cleared | Fresh review, new confirmation, new key |
| `422` on a first send / on a retry | Cleared / Kept | Fresh review / retry or support |
| Unreadable, malformed, vanished or replaced record | Kept as found | Contact support; no retry or new submission |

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
