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
or `USD`) of at least $10,000.00 in whole cents (an exact cent round-trip, so a
valid high price such as $134,217,728.02 passes up to $9,999,999,999.99 and a
genuine sub-cent amount fails), `file_download` or `ai_queryable`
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

Signed-in viewers are never sent to `/login` (it would return them without
re-authentication). Recovery uses the existing `refreshAuth` session recovery,
unchanged; it counts only when it issues a new token for the same account under an
unchanged page-session owner. A terminal refresh refusal (`401`/`403` from
`/auth/refresh`) is cleared by the shared refresh as before (`api/client.ts`),
whose full-page sign-in redirect keeps a listing-local return for this control
only: while the control awaits its own refresh it holds `/listings/{slug}`
(`lib/enterprise-settlement-login-return.ts`), and the shared redirect goes to
`/login?redirect=%2Flistings%2F{slug}` only when the refused flight has the same
page-session owner and that exact listing path is still the current page. Only the
validated path is carried: no query, hash, key, attempt or token. Every other
caller, a stale owner or route, an invalid path and the switch off keep the
default bare `/login`. Owner and single-flight semantics are unchanged. After
sign-in, the same account sees its kept attempt with **Retry the same request**
(same key, nothing sent until chosen); a review needs a fresh explicit
confirmation. Another account's sign-in or a logout clears the attempt.

- Review `401`: one bounded refresh, then the `GET` is repeated once. If that does
  not succeed, the buyer gets **Try again** and support.
- Submission `401`: the attempt is kept and the buyer gets **Restore session**. After
  a successful recovery they must choose **Retry the same request** (same key). The
  `POST` is never replayed automatically.
- `403` (review or submission): neutral account refusal with support. No sign-in or
  refresh. A kept attempt can still be retried with its key.

## Attempt persistence and recovery

Before each `POST`, the control writes two `sessionStorage` entries
(`lib/enterprise-settlement-attempts.ts`), neither holding a token, contact or receipt:

- the record `aim.enterprise-settlement.v1:{listing}:{account}`: the immutable
  attempt (listing UUID, key, rail, revision, currency, cents), written only into an
  empty, readable slot;
- the retry permission `aim.enterprise-settlement.v1:retry:{listing}:{account}`: the
  attempt's key, written after the record.

Both are read back before the `POST`; otherwise nothing is sent. If the permission
cannot be written, the record is rolled back. If the rollback is also refused, the
record stays support only. A record is retryable only while its permission holds
its key. A record with a missing, unreadable or different permission is support only.
That covers interrupted persistence, revoked retry and records written by the
earlier build. A readable empty slot is the only state that admits a new request.
Every removal and the conflict marker compare the exact entry first, so a
replacement is never removed or overwritten.

Page-session owner changes (sign-in, logout, BFCache restore or a cross-tab signal,
via `subscribeAuthSessionOwner` and `installAuthSessionOwnerSignals`) immediately
abort outstanding work and end the spinner. Late review, receipt and lookup results
are ignored, the lookups run again and the slot is read again. An interrupted
submission waits for an explicit same-key retry. The old token gains no new
authority: the next explicit action first re-establishes the same account through
one refresh. A true logout or account change also clears attempts as below.

The auth lifecycle (`store/auth.ts`) owns clearing, also after the buyer has left
the listing: explicit logout clears every attempt, and a newly signed-in identity
drops every other account's attempts. Same-account hydration, token refresh and
re-authentication after session expiry keep that account's attempts. With the
switch off these hooks read and clear nothing.

Unreadable or unavailable storage, a malformed or unknown record, or a record that
vanished or changed before a retry is uncertain intent. The control keeps the
record, shows support only and offers neither retry nor a new request. Unreadable
storage proves no attempt, so it is shown only to a viewer who would otherwise see
the new-request entry. It is never shown to the seller or a buyer with an order.

After a receipt or a definitive stale response (`listing_changed`,
`listing_ineligible`, first-send `422`), the permission and then the record are
removed. If a removal is refused but storage still writes, the exact permission is
overwritten with a non-key marker and the exact record with a `state: settled`
marker (a conflict uses `state: conflict`); either ends retry durably, so a reload
shows support only with no retry or new request. A replacement entry is never
removed or overwritten. Logout clears each key separately: one refused key does not
stop the others, and a refused retry permission is withdrawn by overwrite.

This document also remembers conflicts and attempts it could not remove, so a
remount shows support even when storage refuses the write. Residual (genuine
total refusal only): if storage refuses every mutation (setItem and removeItem)
while reads work, a reload can offer **Retry the same request** again. For a
conflict the server answers the same key with the same `409
idempotency_conflict`; for a receipt it replays the receipt; for a stale response
it re-evaluates the same immutable attempt, which is refused again unless the
listing has returned to that exact reviewed snapshot (then the buyer's original
confirmed intent is recorded once). None creates a replacement intent.

| Outcome | Attempt | Buyer action |
| --- | --- | --- |
| Valid receipt | Cleared | None |
| Valid receipt, removal refused | Kept; permission withdrawn and/or marked `state: settled`; support only | Receipt shown with a note; support confirms |
| Network loss, timeout, malformed `2xx`, unexpected status | Kept | Retry the same key or contact support |
| `429`, `503`, `404` (shutdown/visibility) | Kept | Retry the same key or contact support |
| `401` | Kept | **Restore session**, then explicit same-key retry |
| Terminal refresh refusal | Kept for the same account | Sign in via the listing-local return, then explicit same-key retry |
| `403` | Kept | Support, or retry the same key |
| Owner change while submitting | Kept | Explicit same-key retry (after one refresh) or support |
| `409 idempotency_conflict` | Kept; marked `state: conflict` and/or permission removed | Contact support; terminal across remount and reload (see residual), no retry or new submission |
| `409 listing_changed` / `listing_ineligible` | Cleared (if removal is refused: kept, permission withdrawn and/or marked `state: settled`, support only) | Fresh review, new confirmation, new key |
| `422` on a first send / on a retry | Cleared / Kept | Fresh review / retry or support |
| Unreadable, malformed, vanished or replaced record, or no retry permission | Kept as found | Contact support; no retry or new submission |

A reload with an unconfirmed attempt for the same account restores it and waits
for an explicit retry. Support reconciliation runs through authenticated support
with the buyer's identity (`/support`, no identifiers in the link). The page mounts
the control only while the listing passes the display gate. If the listing loses
display eligibility (hold, price, withdrawal), a kept attempt is no longer shown
and authenticated support is the fallback.

## Validation

Static checks only in the build job; Athena runs the Vitest/jsdom selection:

```sh
rtk proxy env NODE_OPTIONS=--no-experimental-webstorage npx vitest run \
  'app/listings/[slug]/enterprise-settlement-request.test.tsx' \
  'app/listings/[slug]/page.test.tsx' 'app/listings/[slug]/usdc-request.test.tsx' \
  components/ListingPurchasePanel.test.tsx
```

jsdom cannot perform a full-page navigation, so the tests observe the sign-in
target through `loginNavigation` and resume it with the existing
`resumeAuthContinuation`. Before enabling, verify in real Chrome (bundled headless
or a staging profile, never production data): a terminal refresh refusal on review
and on submit lands on `/login?redirect=%2Flistings%2F{slug}` and returns to the
same listing with the kept attempt and no automatic `POST`; owner changes (sign-in
or logout in another tab), Back/Forward and BFCache restore, and tab focus/refocus
end spinners and keep the attempt for an explicit retry; another account sees no
earlier attempt.
