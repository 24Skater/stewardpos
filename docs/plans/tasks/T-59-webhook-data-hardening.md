# T-59 Harden customer data in outbound webhooks

Tier: sonnet. Review: Y (PII, security). Branch: fix/T-59-webhook-pii. Depends: T-35. Source: owner decision 9.

The `order.created` payload keeps the customer's email, phone and card fields, hardened to best practice.
- Card data: only brand, last 4 and the processor reference ever leave the system. A schema test over every event payload builder asserts no PAN, expiry or CVC can appear.
- Per-endpoint data scope: each outbound webhook subscription gets `include_customer_contact` (email, phone). Existing subscriptions keep it on, so nothing breaks; new ones default to on, and the choice is shown in Admin > Webhooks.
- Transport: in hosted mode, an endpoint that receives customer contact data must be `https://`. Standalone warns on `http://`.
- Signing: confirm the HMAC signature covers a timestamp and document a 5-minute replay window; add the timestamp if it is missing. Support two active secrets during rotation.
- Logs: delivery logs and errors never store a payload body with contact data, only event id, endpoint and status.
- Docs: `docs/guides/webhooks.md` gets a "Verifying and protecting webhook data" section with a verifier example.

## Tests
Scope off removes email and phone; card shows brand and last 4 only; hosted refuses http for a contact-data endpoint; a stale timestamp is rejected by the documented verifier; delivery logs contain no email.
