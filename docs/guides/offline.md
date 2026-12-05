# Working offline

The register is an installable-style web app with an offline shell. This guide
covers what works with no connection (T-41 and T-42) and what does not yet.

## What works offline

- **The register screen loads.** A small service worker (`public/sw.js`, production
  builds only) keeps the app shell and its hashed assets. Online, the network is
  used first; offline, the last good shell is served.
- **Items and prices show.** Products, categories, tax and the other settings used
  for pricing are saved in the browser (IndexedDB) every time they load, and read
  back from there when the connection is down.
- **A connection indicator** in the register header says Online or Offline, in
  words, and updates as the connection changes.

## Selling offline

With no connection, completing a sale saves it on the till (IndexedDB) instead of
failing. The cashier sees "Saved offline" and the cart clears; there is no receipt
until the sale syncs. A sale is queued only when the request fails for lack of a
connection. If the server answers with an error (for example, not enough stock) it
is shown as usual and nothing is queued.

| Tender | Offline |
| --- | --- |
| Cash, other manual tenders, your own payment types (Zelle included) | Allowed (a type switched off before sync is still accepted) |
| Card | Refused. A card is only allowed when the terminal adapter reports offline support; the manual and Stripe adapters do not. |
| Gift card | Refused unless the manager sets `offlineGiftCardCapCents` (in `settings.config`, default 0 = not allowed). Up to that cap per sale; checked again on sync. |
| Store credit, membership credit, loyalty points | Refused: they need a live balance. |
| Selling a gift card | Refused. |
| A donation line | Allowed; priced again on sync under the settings then in force. See [donations.md](./donations.md). |
| A campaign | The one chosen at the register travels with the sale. A campaign deactivated while the sale waited is still accepted for it; an unknown or another organization's campaign is refused. See [campaigns.md](./campaigns.md). |

Products with option groups can be added offline only if their options were loaded
online earlier on this till (the product detail is saved the first time it is
fetched). Otherwise the till says the options were not saved and the item cannot be
added.

## What syncs

- Queued sales are sent oldest first, one at a time, when the browser comes back
  online, when the server answers again, when the app starts, and once a minute while
  any are waiting.
- Every queued sale carries a client key. If a send is repeated (a dropped response, two
  tabs) the server returns the first order and creates no second one.
- The server always reprices from current prices. The till's total is only what the
  cashier was shown. If the repriced total differs, the order stores the difference in
  `offlinePriceDiffCents` (repriced minus shown, in cents). A manager lists these with
  `GET /api/orders?offlinePriceDiff=true`. The sale is never silently changed to match.
- A sale the server refuses stays on the till, marked with the reason, and the header
  shows "needs review". It is retried on later syncs and never dropped. Reasons include:
  the signed-in organisation differs from the one that made the sale (409), the
  subscription is read-only or revoked (403 `SUBSCRIPTION_READ_ONLY` /
  `SUBSCRIPTION_REVOKED`), a gift card over the offline cap or short of balance, and any
  other 4xx.
- No answer, a server error or an expired session stops the pass; the rest wait for the
  next try.

## What a manager should check

- The header on a till with unsynced sales: "N unsynced sales, M need review".
- Orders with a non-null `offlinePriceDiffCents`: the customer paid the shown amount, the
  server priced the sale differently.
- Sales marked as refused on a till: sign in as the organisation that made them, fix the
  cause (subscription, gift card balance) and let the till sync again.

## Sync screen and the close gate

- The register header shows the queued count, the time of the last sync ("never" before the
  first) and a **Sync now** button. The button is disabled while a sync runs or while the
  till is offline. Refused sales are listed under **Refused sales** with the server's reason,
  so a manager can see them.
- **A drawer cannot be closed while sales are unsynced.** The Close Drawer button is disabled
  and the dialog says how many sales are waiting and how many were refused, with a Sync now
  button. Refused sales count too: deal with them first.
- The till also sends its count as `X-Offline-Queue` (and `X-Offline-Refused`) on
  `POST /api/drawer/close`. A positive integer is refused with 409 and code
  `OFFLINE_SALES_PENDING`. A missing, zero or malformed header counts as 0. This guards
  against closing before the cash of offline sales arrives; it is not a security control,
  because the header is the till's own word. There is no separate end-of-day close.

## Run the server on the building network

Put the server on the shop's own network, not only in a remote data centre. Then "offline"
means "no internet": the tills still reach the server, sales save normally, and the queue
only matters when the server itself is unreachable.

## What does not work yet

- Anything not on the register screen (admin pages, reports).
- Stock shown on the till is not reduced by queued sales until they sync.

## Privacy on shared tills

- Saved catalog data is keyed by organisation and user. Another user, or another
  organisation, on the same browser never reads it.
- The catalog copy is erased on logout and whenever the signed-in organisation changes.
  Queued sales are not: an unsynced sale is never lost. Each carries its organisation and
  is sent only when that organisation is signed in; another organisation's sales stay put.
- A queued gift card sale holds the card code on the till until it syncs, which is why
  the cap exists.
- The service worker never stores `/api/*` responses; only IndexedDB holds data.

## Deploying

The worker registers only in production builds, so it is not active under
`vite dev`. The bundled nginx config serves `/sw.js` with `no-cache` so updates reach tills;
bump `CACHE` in `public/sw.js` to retire old caches.
