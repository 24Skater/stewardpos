# T-68 Configurable tenders and payment references

Tier: sonnet. Review: Y (tender, money). Branch: feat/T-68-configurable-tenders. Depends: T-39 (journal maps each tender). Source: owner choice 2026-12-04, PROPOSED "Zelle confirmation reference; configurable Venmo, Cash App and other tenders".

Today the register offers a fixed set of methods (`cash`, `card`, `store_credit`, `gift_card`, `zelle`, `other`, `membership_credit` in `services/tender.ts`). Shops take Venmo, Cash App, checks and similar, and record them all as "Other", so reports and the journal cannot tell them apart. Zelle takes no reference, so a cashier cannot record the confirmation number.

## Build
- **Tender types table** (`tender_types`, per org, forced RLS; Postgres and SQLite migrations at the next free numbers): name, enabled, sort order, `reference_mode` (`none`, `optional`, `required`), and a reference label (for example "Confirmation #", "Check #"). Seed one row per org for Zelle (reference optional, label "Confirmation #") so today's Zelle keeps working. Names are unique per org, case-insensitively.
- **Built-in methods stay as they are.** Cash, card, store credit, gift card and membership credit keep their own rules; only the "manual" methods (today's `zelle` and `other`) move to the table. A sale records the custom tender as method `custom` with the `tender_type_id`, plus a snapshot of its name so old sales keep their label if the type is renamed or disabled. Existing `zelle` and `other` payments are not rewritten; reports show them under their old labels.
- **Reference:** stored on the payment (the column exists for store credit and gift cards). Trimmed, at most 64 characters, printable characters only. Required when the type says so (400 otherwise). Shown on the receipt and in the sale detail, never sent in webhooks.
- **Admin screen** under Settings, next to payment settings: add, rename, reorder, enable or disable, and choose the reference mode. A type used by any sale cannot be deleted, only disabled. Permission: the one that guards payment settings today.
- **Register:** enabled types appear as payment buttons after the built-in ones, in sort order. Split tender works with them. A reference box appears when the type takes one. Offline (T-42): queued sales may use a custom type the register had cached; on sync, a disabled type is still accepted (the sale happened), an unknown id is refused as today's unknown methods are.
- **Refunds:** a refund to a custom tender is recorded against the same type, as for `other` today.
- **Reports and journal:** the tender breakdown in the sales report, drawer close and Z report lists each custom type by name. The accounting mapping (T-39) gets one mappable source per tender type, defaulting to the account `other` maps to today. The journal CSV and the QBO, IIF and Xero exports (T-67) carry the type name.
- **Tenancy:** a type id from another org is refused (RLS already hides it; return the same error as an unknown type).
- Docs: the payments guide and the accounting guide; one CHANGELOG line.

## Not now
Card-present processing for these methods, QR codes for Venmo or Cash App, per-type fees.

## Tests
Seeded Zelle type; required reference refused when blank; reference trimmed and capped; disabled type hidden at the register but accepted from an offline queue; another org's type refused; rename keeps old sales' labels; type used by a sale cannot be deleted; split tender with cash; refund to a custom type; report, drawer close and journal group by type name; mapping defaults to the `other` account.
