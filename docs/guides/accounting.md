# Accounting

Admin > Accounting turns each day's takings into a balanced general journal you can download as a CSV and hand to your bookkeeper. With QuickBooks Online connected ([quickbooks-setup.md](./quickbooks-setup.md)) each day is also posted for you; without it nothing is posted, and the code has a port (`AccountingPort`, `OffAccounting`) so other providers and import files plug in without changing the journal. Check your local rules and your bookkeeper's chart of accounts before relying on the figures.

## How a day is built

A day is a calendar day in the store time zone (Settings), so a sale at 23:30 local belongs to that local day. Each day is a set of debit and credit lines, one per source:

| Source | Side | Notes |
|--------|------|-------|
| Sales (per category) | credit | Item value before discounts; gift cards sold and donations are not sales |
| Discounts | debit | |
| Sales tax (per rate name) | credit | Refunded tax reduces it |
| Tips payable | credit | Refunded tips reduce it |
| Gift card liability (sold) | credit | Revenue is recognized when the card is spent |
| Donations | credit | Donation lines are not sales; a refunded donation reverses it. See [donations.md](./donations.md) |
| Tender (cash, card, gift_card, store_credit, membership_credit, zelle (older payments only), other, and one source per payment type you add, including Zelle, for register sales, pickup pay, invoice payments and membership payments) | debit | Gift card and store credit tenders are liability redeemed; a refund to a tender credits it |
| Invoice payments | credit | Money collected against invoices, including membership renewals; the tender is debited |
| Refunds and returns | debit | Value of returned items |
| Tax included in prices | debit | Only for stores whose prices include tax |
| Refund adjustments | credit | Restocking fees and tax included in refunded prices |

Debits must equal credits for every day. If they do not, the journal for that day is refused with an error rather than exported wrong.

Exports can also be split by campaign (QuickBooks class, Xero tracking category) without any new mapping; see [campaigns.md](./campaigns.md).

## Mapping sources to accounts

Each source needs an account (a name or number from your chart of accounts). A mapping with a category, rate or tender name applies to that source; a mapping with the source left blank is the default for its kind. A source with no mapping is never dropped: it appears in the journal as `UNMAPPED` and is listed in a warning on the screen.

Each custom payment type ([payments.md](./payments.md)) is its own tender source, listed as `Tender: <name>` in the journal and every export, and mapped by the type rather than its name, so renaming it keeps its account. Until you map one it posts to the account `other` maps to, then to the tender default, then shows as `UNMAPPED`.

## Download

Pick a date range (at most 366 days) and choose Download CSV: columns are Date, Account, Description, Debit, Credit. Amounts are dollars. API: `GET /api/admin/accounting/journal.csv?from=YYYY-MM-DD&to=YYYY-MM-DD`; reading needs the reports permission and changing mappings needs settings write.

Use the Format picker to download a file that imports into QuickBooks Online, QuickBooks Desktop (IIF) or Xero instead; see [accounting-exports.md](accounting-exports.md) for the import steps.

## Days and time zones

Reports, exports and the books all count a day the same way: a calendar day in the store time zone (Settings > time zone, an IANA name such as America/Los_Angeles). A 22:00 sale in Los Angeles counts on that local day in Sales by day, the report totals, the CSV exports and the journal, not on the next UTC day. "Today", "Last 7 Days" and "Last 30 Days" are store days, and a day is 23 or 25 hours long on the days the clocks change. The month, week and trending exports use store months, weeks (Sunday start) and days too, so they match the Reports screen for the same period.

- Settings refuses a time zone the server does not know ("Unknown time zone"); leaving it empty means UTC. If an older saved zone is not recognised, Settings shows a warning and reports count in UTC until you pick one.
- Report screens wait for your settings to load before asking for figures, so they never show a UTC day first.
- A report covers at most 366 days; a longer range gets a clear error. Date filters accept either a day (`2026-12-05`, read in the store zone, the whole day included) or epoch milliseconds.
- A quote's "valid until" date is a promise to the customer and is still printed as a UTC date.
- **Locations can have their own time zone.** A sale counts on the calendar day of its register's location zone; a location with no zone of its own ("Same as store" on the location screen, the default) uses the store zone, and so do sales with no register or location (invoices, online orders, membership payments). Org-wide and filtered reports count each sale on its own local day, so the reports for each location add up to the org-wide total. The 366-day limit counts those local dates.
- The hourly report reads the register's location zone, falling back to the store zone, and shows the hours of that zone's days. Locations left on the old UTC default now follow the store zone.
- Changing a location's zone re-counts that location's past days in reports (the screen asks first when the location has sales). The accounting journal and QuickBooks entries stay on the store zone, because the books are one set and posted days must not move; a sale near midnight at a location in another zone can therefore fall on a different day in Reports than in the journal. When every location follows (or matches) the store zone, they agree.
- "Today" on the dashboard (and the portfolio card) is each location's own today, summed: the server resolves it (`period=today`), so a location already in tomorrow counts its own new day.
- "Generated" dates and file names on exports are not yet store days.

## Not covered yet

Gift cards voided or expired, reloads taken outside a sale, and cash drawer over/short are not in the journal.
