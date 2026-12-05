# T-64 Card on file form for memberships

Tier: sonnet. Review: Y (payments UI). Branch: feat/T-64-membership-card-form. Depends: T-38. Source: owner decision 13.

Admin > Memberships gets "Add card" on a subscription. It calls `POST /api/admin/memberships/subscriptions/:id/card/setup`, mounts Stripe Elements with the returned client secret (`@stripe/stripe-js` and `@stripe/react-stripe-js`, the org's publishable key from settings), confirms the SetupIntent in the browser, and posts the `seti_...` id to `POST /subscriptions/:id/card`. It shows "Card on file" and "Remove card". The card never touches our server. If a Content Security Policy is set, allow js.stripe.com.

## Tests
Setup flow with a mocked Stripe; an error from Stripe is shown; remove card returns to manual payment.
