# Working offline

The register is an installable-style web app with an offline shell. This guide
covers what works with no connection today (T-41) and what does not yet.

## What works offline

- **The register screen loads.** A small service worker (`public/sw.js`, production
  builds only) keeps the app shell and its hashed assets. Online, the network is
  used first; offline, the last good shell is served.
- **Items and prices show.** Products, categories, tax and the other settings used
  for pricing are saved in the browser (IndexedDB) every time they load, and read
  back from there when the connection is down.
- **A connection indicator** in the register header says Online or Offline, in
  words, and updates as the connection changes.

## What does not work yet

- **Selling offline.** Completing a sale needs the server today. Queued offline
  sales, and re-pricing them on reconnect, arrive in T-42; sync state and the
  end-of-day gate in T-43.
- Anything not on the register screen (admin pages, reports).

## Privacy on shared tills

- Saved catalog data is keyed by organisation and user. Another user, or another
  organisation, on the same browser never reads it.
- It is erased on logout and whenever the signed-in organisation changes.
- The service worker never stores `/api/*` responses; only IndexedDB holds data.

## Deploying

The worker registers only in production builds, so it is not active under
`vite dev`. The bundled nginx config serves `/sw.js` with `no-cache` so updates reach tills;
bump `CACHE` in `public/sw.js` to retire old caches.
