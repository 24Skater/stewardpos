# Campaigns and fundraisers

A campaign is a fundraiser such as a bake sale for youth camp or a mission-trip yard sale. Tag sales with one and the reports show what it raised, donations included, without exporting every sale and sorting it by hand. A sale has at most one campaign.

There is no switch to turn on: with no campaigns nothing changes anywhere. Campaigns are plain names here; a later sync with StewardTable can use the `externalSource` and `externalId` fields each campaign carries.

## Set up

Admin, **Campaigns** (needs the `settings` permission to change anything; `reports` to look):

- **Name**: up to 120 characters, unique in your organization ignoring capitals.
- **Starts** and **Ends**: optional days in the store's calendar (Settings, time zone). A sale can only be newly tagged while the campaign is active and today is within them.
- **Goal**: optional amount; the screen shows how much was raised against it.
- **Active**: switch off to stop new sales being tagged. Sales already tagged keep their tag.

Each campaign shows its order count, sales (after refunds), donations and progress to the goal. **Raised** is sales after refunds plus donations after refunds. A campaign with tagged sales cannot be deleted, only deactivated; one nothing was sold under can be deleted.

Changes are audited.

## At the register

On the register's admin edit screen choose a **Default campaign**. Every sale rung there takes it while it is open (active and within its dates). If it has been deactivated or has ended, the register simply tags nothing.

On the payment screen the **Campaign** picker starts on the default. The cashier can pick another open campaign or choose None before paying. The picker only appears when there is something to choose.

A campaign that is inactive or out of date cannot be newly applied; the server refuses it. A sale rung offline keeps the campaign chosen at the register: if the campaign was deactivated while it waited, the sale is still accepted with its tag on sync (see [offline.md](./offline.md)).

## Changing a sale afterwards

An admin (with the `settings` write permission) can move a sale to another campaign, or clear it, for a mistake at the register: `PATCH /api/orders/:id/campaign` with `{ "campaignId": "<id or null>" }`. The audit log records the old and the new campaign. A refund stays with the campaign of the original sale and reduces that campaign's figures, whichever day the refund is raised.

## Reports

Admin, Reports, **Campaigns** shows, for the chosen dates and each campaign:

| Column | Meaning |
| --- | --- |
| Orders | Sales tagged with the campaign in the range |
| Gross sales | Item value before discounts and tax, without donations or gift cards sold |
| Refunds | Completed refunds raised in the range for those sales, not counting donations given back |
| Net sales | What was charged, less refunds, without tips, donations or gift cards sold |
| Donations | Donation lines (see [donations.md](./donations.md)) less donations refunded; never part of sales |
| Raised | Net sales plus donations |

The API is `GET /api/reports/campaigns?from=&to=&campaignId=` (all campaigns, or one) and the same with `/campaigns.csv` for a CSV. Refunds are matched on the day the return was raised, as in the other reports.

The sales summary (`GET /api/reports/sales-summary`) and the receipts search (`GET /api/receipts/search`) also accept `?campaignId=`. The other reports do not.

## Accounting exports

The general journal and the QuickBooks Online, QuickBooks Desktop IIF and Xero files take an optional **Split by campaign** on Admin, Accounting (`?campaigns=1` on the download). Each line is then split per campaign and carries it: a `Campaign` column in the CSV, the **Class** in QuickBooks Online and IIF, and the tracking category `Campaign` in Xero. Each campaign's lines balance on their own; sales with no campaign and invoice payments have an empty campaign. No new account mapping is needed. Create the classes (QuickBooks) or tracking options (Xero) with the campaign names first, as those tools expect. See [accounting-exports.md](./accounting-exports.md).

## Webhooks, inbound orders and other organizations

- `order.created` carries `campaign: { id, name }`, or `null` ([webhooks.md](./webhooks.md)).
- An inbound order may include `"campaignId": "<id>"` ([inbound-orders.md](./inbound-orders.md)). The campaign must be open for new sales. A campaign id that does not exist or belongs to another organization is refused with the same 400 "Unknown campaign" everywhere one is accepted (checkout, a retag, a register default, a report filter, an inbound order).

## Not included

Several campaigns on one sale or line, campaign landing pages, pledges and donor management.
