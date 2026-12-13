# Dormant Listing Q&A and Respond continuity

The local module accepts a synthetic or server-provided grant for a single visit, flow and resource. It synchronously seals each accepted revision in tab storage. The grant keeps the same credential, scope and admission time through sign-in and same-account session generation changes. Once a handle observes the new binding, it retires its snapshot and key and returns `conflict`. Reopen with the current grant to reconcile a lost acknowledgement. Explicit server revocation or a matching grant for a different account retires the handle and clears the credential's sealed slot.

The local deadline is the earlier of the fixed server continuity cutoff and one hour from original admission. The server may shorten its cutoff. The authorization adapter must pass a fixed continuity deadline and fence delayed responses. A live handle retires its snapshot and key at the cutoff even when revalidation fails. Its current unsent draft can be returned only while the same binding is affirmatively authorized, and revocation or account change permanently drops the draft. A bare `expired` decision carries no binding information. Reload cannot recover an expired draft. Boot cleanup can clear a matching sealed slot under an explicit retirement decision or a matching active grant at the local cutoff.

The synthetic Playwright fixture intercepts requests, blocks service workers and uses the headless Google Chrome channel. It covers immediate same-task reload, the 20-turn Unicode journey alongside a Respond snapshot at the 2 MiB serialized limit, atomic overflow, interrupted-turn recovery and deadline boundaries. The byte limit is per checkpoint. The browser's tab storage quota is shared by the origin's slots, so a failed write preserves the previous revision even when the new snapshot fits the per-checkpoint limit.

## Deferred integration

- Server authorization, key release, credential issuance, cookie and Origin validation, absolute expiry and Redis retirement or rebinding.
- A revalidation adapter with a server-offset clock, response fencing, and proof that a live document still belongs to the authorized visitor. Wire boot cleanup, deadline handling, and revalidation on navigation and `pageshow` before rendering private state.
- Product surfaces and routes for Listing Q&A, Respond, auth return and seller setup. Inquiry association, send intent, delivery and rollout need separate verification.
- Browser lifecycle and device coverage beyond a same-tab Chrome reload belongs to the integration slice.
