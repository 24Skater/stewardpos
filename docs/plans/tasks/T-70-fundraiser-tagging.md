# T-70 Fundraiser and campaign tagging on sales

Tier: sonnet. Review: Y (reports feed accounting). Branch: feat/T-70-fundraiser-tagging. Depends: T-69 (donations are tagged too). Source: owner choice 2026-12-04, PROPOSED "Campaign or fundraiser tagging on sales, aligned with Table".

Churches and nonprofits run fundraisers (a bake sale for youth camp, a mission-trip yard sale). They need to know what each one raised, including donations, without exporting every sale and sorting it by hand.

## Build
- **Campaigns** (`campaigns`, per org, forced RLS; Postgres and SQLite migrations at the next free numbers): name (unique per org, case-insensitively), optional start and end dates in the store's calendar, optional goal in cents, active flag. Before naming fields, check whether StewardTable has a matching concept (as T-30 did for vendors) and reuse its vocabulary; keep `external_source` plus `external_id` columns for a later sync.
- **Tagging a sale:** a sale carries at most one `campaign_id`. A register can have a default campaign (set on the register in admin) that applies to every sale rung there while the campaign is active and within its dates. The cashier can change or clear it on the payment screen before paying. An inactive or out-of-date campaign cannot be newly applied; sales already tagged keep their tag.
- **Admin screen:** list, add, edit, deactivate; each campaign shows sales total, donation total (T-69), order count and progress to its goal. A campaign with tagged sales cannot be deleted, only deactivated.
- **After the sale:** an admin may change a sale's campaign (for a mistake at the register), audited with the old and new campaign. Refunds stay with the original sale's campaign and reduce its totals.
- **Reports:** a campaign report (date range, one campaign or all) with gross sales, refunds, net, donations and order count, plus CSV. Existing reports gain an optional campaign filter where it is cheap (sales summary, orders list); do not add it everywhere.
- **Journal:** the journal CSV and exports (T-67) gain an optional campaign column (class or tracking category where the format has one: QBO class, Xero tracking). No new account mapping.
- **Webhook:** `order.created` includes `campaign: { id, name } | null`.
- **Offline (T-42):** a queued sale keeps the campaign chosen at the register; on sync a campaign deactivated meanwhile is still accepted for that sale.
- **Inbound orders (T-33):** accept an optional campaign by id; an unknown or another org's campaign is a 400.
- **Tenancy:** a campaign id from another org is refused everywhere (RLS hides it; return the unknown-campaign error).
- Docs: a short campaigns guide, the reports guide, the accounting guide; one CHANGELOG line.

## Not now
Several campaigns per sale or per line, campaign landing pages, pledges, donor management.

## Tests
Register default applies only while active and in dates; cashier override and clear; inactive campaign refused for new sales but kept on old ones; admin retag audited; refund reduces the original campaign; report totals with donations and refunds; CSV; journal column; webhook field; offline sale after deactivation accepted; inbound with another org's campaign refused; campaign with sales cannot be deleted.
