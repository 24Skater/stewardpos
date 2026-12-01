# Customer display

A second screen that faces the customer: the live cart, a tip prompt on a touch screen, and a thank-you after payment. Off by default: turn on the `customerDisplay` feature in Settings (tips need `tips` as well).

```json
{ "features": { "customerDisplay": true } }
```

## Pairing a screen

1. In Admin, Registers, press the monitor icon on the register's row, choose **Touch screen** if the display takes taps, and press **Add display**. A pairing code appears once and expires after 15 minutes.
2. On the second screen open `/display` and type the code. The screen keeps its own token in the browser and shows your logo and store name until a sale starts.
3. The same dialog lists the register's displays. Switch **Touch** on or off, or **Revoke** a display; a revoked screen is cut off at once and asks for a new code.

A display belongs to one register and only ever sees that register's cart. A register can have several displays.

## Same-browser fallback

With no second device, press **Customer display** in the register's header. It opens `/display?local=1` in a new window that follows the register through the browser. Drag it to the second monitor. This window never takes a tip, and it does not need pairing.

## What the customer sees

Item names, quantities, line totals, subtotal, discount, tax, tip, and total, then a thank-you for a few seconds after payment, then the idle screen. Every figure is priced by the server from the catalog and your tax settings; the register sends only what is in the cart. Nothing from Settings, no credentials and no customer details are sent to a display.

## Tips on the display

A tip prompt appears only when tips are on **and** the display is a touch screen. The customer taps a preset or types an amount. The server checks it against your configured presets, the custom-amount switch, and a ceiling (a custom tip cannot exceed the sale before tax), then the register adopts it before tender. The cashier can still change the tip at the register; the display does not show a tip typed there. See [tips](tips.md).

## What a display token can do

Only two things: read its register's stream (`GET /api/display/stream`, server-sent events) and choose a tip (`POST /api/display/tip`). It is refused everywhere else, including by the register and admin routes. The register pushes its cart with `PUT /api/display/cart`; pairing is `POST /api/display/pair`, which is rate limited like register pairing.

Check your local rules on showing prices and tips to customers.

## Limits

The live state is held in the server process, so run one API instance (or add a shared channel first). If the connection drops, the display reconnects on its own every few seconds.
