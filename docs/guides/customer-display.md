# Customer display

A second screen facing the customer. It shows the shop's logo while idle, the sale as the cashier rings it, a thank-you after payment and, on a touch screen with tips on, tip buttons. Off by default: switch on `features.customerDisplay` in Settings.

## Setting one up

1. Admin, Registers, the monitor icon on the register. Choose whether the new display is a touch screen and press Add display.
2. Open `/display` on the second screen and type the pairing code. The code is shown once, is good for 15 minutes and works once.
3. On the register, the Customer display button opens `/display` in a new window of the same browser. That window mirrors the sale without any pairing, but it is read-only: it never offers tips.

A display can be switched between read-only and touch at any time, and revoked from the same dialog. A revoked display stops receiving at once and falls back to the pairing form.

## What a display can and cannot do

A display has its own token (`X-Display-Token`), stored only as a hash on the server, separate from the register's own token. It can:

- read the current sale of its own register (`GET /api/display/stream`);
- when tips are on and it was paired as a touch screen, send one tip choice for the sale in progress (`POST /api/display/tip`), either a preset percentage the shop offers or a custom amount no larger than the sale, when the shop allows custom tips.

It cannot reach any other route, any other register, order history, customers, settings or prices. Every other route rejects the token. The pairing endpoint is rate limited like register pairing.

## How the sale reaches the screen

The register reports what is in its cart (`PUT /api/display/cart`), and the server prices it exactly as it prices a quote: catalog prices, tax rules, discounts, tip rules. The register never sends a figure. The display receives lines (name, options, quantity, price), subtotal, discount, tax, tip, total and the payment state, pushed over a server-sent event stream when the cart changes. No cost, margin, staff name or customer detail is in it.

## Tips

The customer's tip is a choice. The server checks it against the shop's presets and the custom-tip setting, prices it, and shows the result on the display. The register picks the choice up within a couple of seconds and shows it in its own tip selector before tender. Checkout still prices the tip on the server like any other, so the display can never set what is charged. The cashier can change or clear the tip until the sale is paid.

## Limits

The current sale is held in the memory of the API process. Run one API instance per shop (the default), or a display may stream from an instance that has not seen the register's cart. Check your local rules for what a customer-facing screen must show.
