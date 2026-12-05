# Payments

The register takes cash, a card reader, store credit, gift cards and membership credit as built-in tenders. Settings > Payments adds your own manual payment types (Venmo, Cash App, checks, a second Zelle account) so reports and the books can tell them apart instead of lumping them under "Other".

## Your own payment types

Settings > Payments > Other payment types. Each type has:

- **Name**, at most 40 characters, unique in your shop ignoring case.
- **On or off.** Off hides it from the register. Sales already rung under it keep its name.
- **Order.** Types show on the register after the built-in buttons, in the order listed; use the arrows to move one.
- **Reference.** None, optional or required, with a label such as "Confirmation #" or "Check #". The cashier types it in a box beside the buttons. It is trimmed, at most 64 characters, printable characters only, and stored with the payment. A required reference left blank is refused with a 400. It shows on the receipt and in the sale detail and is never sent in webhooks.

A type a sale has used cannot be deleted; switch it off instead. Changing a type needs the settings write permission, the same as the other payment settings.

A sale records the payment as method `custom` with the type's id and a copy of its name, so renaming or switching off a type never relabels an old sale. Split tender works as usual: a custom type can take the rest of a sale after store credit, a gift card or membership credit.

## Zelle

Zelle is one of your payment types, not a separate switch. Every shop has a Zelle type (reference optional, label "Confirmation #"); turn it on under Settings > Payments > Other payment types. The register no longer has its own Zelle button, and Settings no longer has a Zelle switch or destination field.

When this changed, a shop that had the old Zelle switch on got its Zelle type turned on, and an account mapped to the old `zelle` tender was copied to the type's source (unless the type already had one). The old Zelle phone or email text is no longer shown anywhere; put it in the type's name or your receipt footer if customers need it.

The server still accepts method `zelle` (older registers with queued sales, API clients). Those payments, and every earlier one, are not rewritten; reports, the drawer breakdown, the journal and receipts show them as "Zelle", and a type named Zelle is counted on the same line.

## Where else payment types work

Besides register sales, the same enabled types, with the same reference rules, are offered as buttons on:

- **Pickup pay** (Take payment on an unpaid pickup order): `POST /api/pickup/orders/:id/pay` accepts `{ method: 'custom', tenderTypeId, reference?, amount }`. Cancelling a paid pickup order records the refund against the same type's name.
- **Invoice payments** (Record payment on an invoice, and the counter payment screen): `POST /api/invoices/:id/payments` accepts `{ method: 'custom', tenderTypeId, reference?, amountCents }`. The payment stores the type id and a copy of its name; the invoice screen, its PDF and the payment history show the name and reference. Invoice payments post to the same journal source as register sales of that type, so the account mapping applies.
- **Membership payments** (Record payment on the Memberships screen, which pays the renewal invoice): `POST /api/admin/memberships/subscriptions/:id/payments` accepts the same fields. Card-on-file renewals stay card.

An unknown type, another shop's type or a switched-off type is refused with the same 400 as at the register; a required reference left blank is refused. A type used by any of these payments cannot be deleted.

## Offline

A sale rung offline may use any type the register had cached. When it syncs, a type switched off in the meantime is still accepted (the sale happened); an unknown type id is refused, as an unknown method always was. See [offline.md](./offline.md).

## Reports

The sales report's payment mix and the drawer's tender breakdown (`tenders` on `GET /api/drawer/current` and on the close response) list each type under the name it was rung under. A refund to the original payment goes back to the same type.

Check your local rules on recording and keeping payment references.
