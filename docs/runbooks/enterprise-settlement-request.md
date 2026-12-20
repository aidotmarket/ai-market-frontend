# Enterprise Wire / Escrow.com request control

S2195 I3 AC7 (Gate 2 Chunk 4), integrated by S2199. A secondary **Request
Enterprise Wire / Escrow.com** control sits after the USDC request in the listing
price card (`app/listings/[slug]/page.tsx`, `components/EnterpriseSettlementRequest.tsx`).
It records a buyer's payment preference for a human, mediated follow-up. It does
not reserve, price, contact, pay or accept a licence. Card checkout, USDC and
licence choices are unchanged.

The async server page calls the display gate from the server-safe pure module
`lib/enterprise-settlement.ts` (switch, gate and shared constants, no client
imports) and imports only the client component's default export for JSX.

## Switch

`NEXT_PUBLIC_ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED` defaults to `false` and is
inlined at build. Only the literal `true` enables it. Off, the page mounts
nothing, reads or clears no attempt storage and sends neither route request.
Changing it requires a rebuild and redeploy. For rollback, disable the backend
`ENTERPRISE_SETTLEMENT_REQUESTS_ENABLED` first, then rebuild the frontend with the
flag off. Older assets then receive the backend's generic `404`, which the
control shows as unavailable while keeping any unconfirmed attempt.

## Display gate (advisory)

The page mounts the control only with the USDC safeguards (no pending seller
terms, hidden panel or purchase hold) plus the public listing shape:
`purchasable: true`, `purchase_hold_reason: null`, `buyer_approval_required: false`,
`is_accessible_for_free: false`, `free: false`, `license_status` absent (licences
off) or `bound`, a verifiable licence, numeric `one_time` pricing (currency absent
or `USD`) of at least $10,000.00 in whole cents, `file_download` or `ai_queryable`
fulfilment, no covered (`public_fields`), generated-sample or reference
projection, no test marker if present and no synthetic harness traffic. Whole
cents use an exact cent round-trip, so valid high prices such as $134,217,728.02
pass up to $9,999,999,999.99 and genuine sub-cent amounts fail. Missing or
malformed evidence hides the control.

After auth hydration, signed-in buyers also need a strict ownership lookup
(`getListingOwnership(id, { strict: true })`, which rejects anything but a boolean
`is_owner`; other callers keep the default contract) and a complete order lookup:
`/orders/mine` in pages of 100 until a short page, up to 20 pages. Every row needs
a UUID `listing_id` and a string `status`. Any order for the listing outside
`cancelled`/`refunded` blocks. A failed, malformed, oversized or incomplete lookup
hides the entry. The server review and write decide eligibility for every
submission. The lookups run once per mount and only for a state that can lead to
a new review: a restored pending or support-only attempt is shown without them,
and they start only if that attempt later ends in a fresh review (for example
after `listing_changed`). The definitive answer to that retry (`listing_changed`,
`listing_ineligible`) stays visible whatever the lookups decide; only its
**Review current details** action waits for them and appears only if they pass.

## Contract and session

`GET` and `POST /api/v1/listings/{listing_id}/enterprise-settlement-request`, as
deployed dark by the backend. Both send the current native bearer with its
derived `X-CSRF-Token` (`lib/session-csrf.ts`), `credentials: include`,
`no-store`, and no shared-client refresh or replay. The review always shows the
server's current active version and price, whatever version a deep link or the
selector shows. `POST` sends one UUIDv4 `Idempotency-Key` header and exactly
`rail`, `review_revision`, `currency`, `price_cents` and `confirmed: true`.
Nothing goes in a URL query. Only a validated `200`/`201` receipt (exactly
`request_id`, an `ESR-` reference and `status: received`) shows **Request
received**, with the reference only.

Signed-out viewers go to the landed opt-in listing-local sign-in,
`listingLoginContinuationHref('/listings/{slug}')`
(`docs/runbooks/customer-request-auth.md`), which survives OAuth (Google, GitHub),
email links, callback 2FA and the sign-up hop. After sign-in they review and
confirm again; nothing is submitted automatically.

Signed-in viewers are never sent to `/login` by the control. Recovery uses the
existing `refreshAuth`. A refresh counts only when it issues a new token and
reloads the account under an unchanged page-session owner; `refreshAuth` then
records that account as established for the session (see below). A terminal
refresh refusal is cleared by the shared refresh as before. Its sign-in redirect
uses the same listing-local URL while the control awaits its own refresh, or
while its strict ownership and paginated order lookups are outstanding (their
`401` can start the shared refresh). This applies only under the same owner and
on that exact listing page (`lib/listing-login-return.ts`). Holds are independent,
so releasing one never drops another. The hold is scoped by owner and pathname,
not by the initiating caller: a different shared-refresh caller whose refusal
lands on the same listing page, under the same owner, while a hold is
outstanding also gets the listing-local URL. That overlap is intentional and
bounded. It is a navigation to the same listing's sign-in, carries no attempt
data and never submits. Outside a hold, on another page or under another owner,
every caller keeps bare `/login`.

- Review `401`: one bounded refresh, then the `GET` is repeated once. Otherwise
  **Try again** and support.
- Submission `401`: the attempt is kept and the buyer gets **Restore session**,
  then an explicit **Retry the same request** (same key).
- `403`: actionable refusal with support, no sign-in or refresh. A kept attempt
  can still be retried with its key. A review refusal is retired once the same
  account's session generation changes (rotated token or owner change), which
  allows a fresh review.

Page-session owner changes (sign-in, logout, Back/Forward cache restore or a
cross-tab signal) retire the control: outstanding work is aborted and late
results are ignored.

Account establishment is session-level state (`lib/auth-session-owner.ts`), not
component state, so it survives navigation and remounts. It binds the owner
generation to the authenticated account. A signed-in viewer's stored attempt is
read, and private lookups or the bearer are used, only while that account is
established for the current generation:

- the page session's first generation is established by ordinary hydration;
- a later generation only by a completed sign-in (password, OAuth, email link,
  2FA) or by `refreshAuth`, after a new token and a successful account reload
  whose token subject, if present, is that account;
- any owner change (including Back/Forward cache restore and a cross-tab
  signal), loss of the cross-tab signal, or the last signal user leaving drops
  it. The application shell keeps the signal installed across listing mounts
  (`components/allai/AllAIContext.tsx`), so a change made in another tab while
  the listing is unmounted still advances the generation here.

Until then the control shows only a neutral **Confirming your session…** status,
also on a remount after navigating away. It shows no earlier intent, summary,
rail or retry and makes no private lookup until one refresh (holding the
listing return) establishes whichever account now holds the session:

- the same account: its stored attempt is read again (a pending attempt keeps
  its original key for an explicit retry) and the lookups run if needed;
- another account: the store's identity change retires the previous account's
  attempts before anything is shown. A renewed credential naming another account
  also retires them;
- a refresh that issues nothing new, fails transiently or cannot reload the
  account: a neutral **Try again** with support, still without the attempt;
- a terminal refusal: the shared refresh clears the session and returns to this
  listing. Without an explicit logout this is expiry, so the attempt stays for
  the same account.

An interrupted submission (owner change while the `POST` is outstanding) has its
permission disarmed, so after confirmation it is support only with its record.

Explicit logout is announced on the existing owner signal as
`{ type: 'owner_changed', reason: 'logout' }`: the same message type, so existing
receivers treat it as an ordinary owner change, and no identity, token, key or
attempt. Received changes are never rebroadcast. Every participating tab, with or
without a listing mounted, clears all enterprise attempts and retry permissions
on receipt (`store/auth.ts`), independently of the server revocation and of any
refresh in flight. Nothing can be established under the generation that began
with the received logout, so a refresh that succeeds before the revocation lands
cannot restore the logged-out account here, and earlier work is fenced by the
owner change, so it cannot recreate an entry. The next owner change (a sign-in
here or in another tab) lifts that. The receiving tab's own session is otherwise
handled as before: a refused refresh signs it out with the listing return.

## Attempt persistence and recovery

Two `sessionStorage` entries per listing and account
(`lib/enterprise-settlement-attempts.ts`). Neither holds a token, contact, receipt
or case data, and `localStorage` is never used:

- the record `aim.enterprise-settlement.v1:{listing}:{account}`: the immutable
  attempt (listing UUID, key, rail, revision, currency, cents), written only into
  an empty, readable slot and never rewritten;
- the retry permission `aim.enterprise-settlement.v1:retry:{listing}:{account}`:
  the attempt's key, present only while a same-key retry is allowed.

Support only is the durable default. A fresh confirmation writes and reads back
the record alone, otherwise nothing is sent. Immediately before every `POST`
(first send or retry), the exact record is read back and its permission must be
readable and disarmed: removed, or else overwritten with a non-key marker.
Otherwise nothing is sent and the attempt is support only. Only an ordinary
ambiguous response (network loss, timeout, malformed `2xx`, unexpected status,
`401`, `403`, `404`, `429`, `503`) restores the exact permission. It is never
written over another attempt's or an unreadable permission, and is read back; if
it cannot be restored the attempt is support only. As a result a known
`409 idempotency_conflict`, an interrupted flight (abort, reload or owner change
while the `POST` is outstanding) and storage that refuses writes all leave the
exact record for authenticated support. None of them leaves a retry or allows a
fresh key, across remounts and fresh-module reloads. Every removal or overwrite
compares the exact entry first, so a replacement is never removed or overwritten.

One reader interprets both entries for initialization, confirmation, retry and
recovery. A new request is admitted only when both are readable, the record is
empty and the permission is absent or withdrawn. The following are uncertain
intent: support only, never a new review, a fresh key or a retry. The permission
is left in place for support.

- unreadable storage (either entry);
- a malformed or unknown record;
- a lost record beside a live or unrecognised permission (orphan);
- a record that vanished or changed before a retry.

The auth lifecycle (`store/auth.ts`) owns clearing, also after the buyer has left
the listing. Explicit logout, in this tab or another participating tab, clears
every attempt, and one refused key does not stop the others (a refused
permission is withdrawn by overwrite). A newly signed-in identity drops every
other account's attempts. Same-account
hydration, token refresh and re-authentication after expiry or a terminal
refusal keep that account's attempts for an explicit same-key retry. An email
link that signs in from a new tab does not carry the attempt; it stays in its
own tab.

| Outcome | Attempt | Buyer action |
| --- | --- | --- |
| Valid receipt | Cleared | None |
| Valid receipt, removal refused | Kept without permission: support only | Receipt shown with a note; support confirms |
| Network loss, timeout, malformed `2xx`, unexpected status | Kept, permission restored | Retry the same key or contact support |
| `429`, `503`, `404` (shutdown or visibility) | Kept, permission restored | Retry the same key or contact support |
| `401` | Kept, permission restored | **Restore session**, then explicit same-key retry |
| Terminal refresh refusal (expiry) | Kept for the same account | Listing-local sign-in, then explicit same-key retry |
| Explicit logout in this or another participating tab | Cleared | Fresh review and confirmation after signing in |
| `403` | Kept, permission restored | Support, or retry the same key |
| Permission cannot be restored after any of the above | Kept without permission | Contact support |
| Owner change, abort or reload while submitting | Kept without permission | Contact support (after the account is confirmed) |
| `409 idempotency_conflict` | Kept without permission | Contact support; no retry or new submission |
| `409 listing_changed` / `listing_ineligible`, first-send `422` | Cleared (if removal is refused: kept without permission, support only) | Fresh review, new confirmation, new key |
| Retry `422` | Kept, permission restored | Retry or support |
| Unreadable entry, malformed, vanished or replaced record, orphaned permission, or no retry permission | Kept as found | Contact support |

Storage that refuses every mutation sends nothing, because the record cannot be
written first. There is no longer a total-refusal retry residual.

Advisory residuals:

- **Tabs without the signal.** A tab that cannot open the cross-tab channel
  (no `BroadcastChannel`) or loses it cannot hear another tab's logout; its
  attempts then follow the expiry path. Loss also drops establishment, so the
  account is confirmed again before anything is shown.
- **Abandoned flight.** A same-key retry is lost after an interruption mid-flight
  (reload, navigation or owner change while a request hangs, up to its 20-second
  timeout) even when the server never received the request. That tab cannot
  start a new request for the listing until the attempt is cleared by logout or
  the tab closes. Support reconciles by the buyer's identity; Deal Desk and
  support notes should cover it.
- **A first-send `404`** keeps a retryable attempt even though the backend rolls
  back every `404` (Fable L2). This is the conservative direction.

Support reconciliation runs through authenticated support with the buyer's
identity (`/support`, no identifiers in the link). If the listing loses display
eligibility (hold, price, withdrawal), a kept attempt is no longer shown and
authenticated support is the fallback.

## Validation

Static checks only in the build job. Athena runs the Vitest/jsdom selection:

```sh
rtk proxy env NODE_OPTIONS=--no-experimental-webstorage npx vitest run \
  'app/listings/[slug]/enterprise-settlement-request.test.tsx' \
  'app/listings/[slug]/page.test.tsx' 'app/listings/[slug]/usdc-request.test.tsx' \
  components/ListingPurchasePanel.test.tsx \
  lib/request-auth-return.test.ts app/auth/request-prefill.test.tsx
```

The AC7 suite uses the real auth store, shared refresh, page-session owner,
attempt storage, sign-in form and OAuth/email callbacks (including callback 2FA).
Only the network and the router are replaced. The two buyer lookups are
replaced too, except in the real shared-refresh lookup cases, which send ownership
and order `401`s through the real shared client. Each test
loads fresh application modules, so a reload is real fresh module state. jsdom
cannot perform a full-page navigation, so the tests observe the sign-in target
through `loginNavigation`. Before enabling, verify in real Chrome (bundled
headless or a staging profile, never production data): terminal refusal on
review and on submit lands on the listing-local sign-in and returns with the kept
attempt and no automatic `POST`; owner changes, Back/Forward cache restore and tab
refocus end spinners and withhold the attempt until the account is confirmed,
also after navigating away and back; logout in a second tab clears the first
tab's attempt with and without the listing open; another account sees no earlier
attempt.
