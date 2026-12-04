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

A Zelle type (reference optional, label "Confirmation #") is created for every shop, switched off. The register's original Zelle button, driven by the Zelle switch above it, is unchanged; to record confirmation numbers, turn the Zelle type on and the old Zelle switch off. Existing Zelle and Other payments are not rewritten and keep their labels in reports.

## Offline

A sale rung offline may use any type the register had cached. When it syncs, a type switched off in the meantime is still accepted (the sale happened); an unknown type id is refused, as an unknown method always was. See [offline.md](./offline.md).

## Reports

The sales report's payment mix and the drawer's tender breakdown (`tenders` on `GET /api/drawer/current` and on the close response) list each type under the name it was rung under. A refund to the original payment goes back to the same type.

Check your local rules on recording and keeping payment references.
