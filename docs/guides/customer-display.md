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
- when tips are on and it was paired as a touch screen, send one tip choice for the sale in progress (`POST /api/display/tip`), either a preset percentage the shop offers or a custom amount within the shop's custom tip limit, when the shop allows custom tips.

It cannot reach any other route, any other register, order history, customers, settings or prices. Every other route rejects the token. The pairing endpoint is rate limited like register pairing.

## How the sale reaches the screen

The register reports what is in its cart (`PUT /api/display/cart`), and the server prices it exactly as it prices a quote: catalog prices, tax rules, discounts, tip rules. The register never sends a figure. The display receives lines (name, options, quantity, price), subtotal, discount, tax, tip, total and the payment state, stored in the database against the register and pushed over a server-sent event stream when the cart changes. The stored copy holds only what the screen shows (no ids), plus the pre-tax amount the tip rules need and the customer's tip pick until the register applies it. No cost, margin, staff name or customer detail is in it.

## Tips

The customer's tip is a choice. The server checks it against the shop's presets, the custom-tip setting and the custom tip limit, prices it, and shows the result on the display. The register picks the choice up within a couple of seconds and shows it in its own tip selector before tender. Checkout still prices the tip on the server like any other, so the display can never set what is charged. The cashier can change or clear the tip until the sale is paid.

## Custom tip limit

Settings, Features, once Tips is on: the most a custom tip amount may be. Choose a percent of the sale before tax (up to 500%), a fixed amount (up to $10,000) or no limit. The default is 100% of the sale before tax. The limit is checked on the server for a custom tip from the display and for one typed at the register at checkout, so the two cannot disagree. Preset percentages are not affected. A tip over the limit is refused with "That tip is more than the shop allows", and the customer display only enables the custom amount up to the limit.

## Several API instances

The current sale of each register is kept in the database (`display_states`, one row per register with a version), so an API restart loses nothing: a display that connects or reconnects is sent the stored sale straight away. A stale write cannot replace a newer one: the register's cart report carries the time its request began and is ignored if a newer report is stored, and a tip pick is stored only if the sale is still the version it was priced against (otherwise the display is told to choose again).

Each instance pushes only to the streams connected to it. To let several instances serve displays, every open stream also re-reads its register's stored version every 2 seconds (one primary-key read per open display) and pushes when it changed, so a display on another instance than the register's catches up within about 2 seconds, with no pub/sub. A revocation made on another instance still closes the stream on the next 25 second check. The register's own 2 second poll for the tip choice reads the stored choice, so it works from any instance.

A paired display may hold at most two live streams on one instance. When a third opens (for example a display that reconnects after a network drop before the old connection times out), the oldest is closed, so the display is never locked out. The cap is per instance, not cluster-wide.

Check your local rules for what a customer-facing screen must show.
