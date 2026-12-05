# Accounting import files

Admin > Accounting > General journal has a Format picker. Besides the generic journal CSV (see [accounting.md](accounting.md)), three files import directly. Each day is one journal entry, debits equal credits on every entry, and amounts are dollars with two decimals.

API: `GET /api/admin/accounting/journal.<format>?from=YYYY-MM-DD&to=YYYY-MM-DD` with `<format>` of `csv`, `qbo`, `iif` or `xero` (reports read permission; at most 366 days).

Before you export, map every source to an account. An unmapped source is written as `UNMAPPED` so the import fails loudly instead of posting to the wrong account. In every tool the account text must match an account that already exists there, so use the names (QuickBooks) or codes (Xero) in the mapping.

## QuickBooks Online (`qbo`)

Columns: `*JournalNo,*JournalDate,*AccountName,*Debits,*Credits,Description`. The journal number is the date as `YYYYMMDD`; dates are `MM/DD/YYYY`.

1. In QuickBooks Online choose Settings > Import data > Journal entries (or search "Import data").
2. Upload the file and choose Next; the columns are already named, so confirm the mapping.
3. Check that each date shows debits equal to credits, then Import.

If your company date format is day first, change it under Account and settings > Advanced, or edit the dates before upload.

## QuickBooks Desktop (`iif`)

A tab-separated IIF file with one `GENERAL JOURNAL` transaction per day, debits positive and credits negative. Dates are `MM/DD/YYYY`.

1. Back up the company file.
2. Choose File > Utilities > Import > IIF Files and pick the downloaded `.iif` file.
3. Open Lists > Chart of Accounts to confirm the accounts exist (IIF does not create missing accounts the way you want), then review the journal entries under Company > Make General Journal Entries.

## Campaigns

Tick **Split by campaign** (or add `campaigns=1` to the download URL) to add the fundraiser to each line: a `Campaign` column in the general CSV, `Name,Currency,Location,Class` in the QuickBooks Online file (the campaign is the Class), a `CLASS` column in the IIF file, and `TrackingName1,TrackingOption1` in the Xero file (tracking category `Campaign`). Create the classes or tracking options first. Without the option the files are unchanged. See [campaigns.md](./campaigns.md).

## Xero (`xero`)

Columns: `*Narration,*Date,Description,*AccountCode,*Amount`. The narration is "Daily takings" plus the date; dates are `DD/MM/YYYY`; debits are positive and credits negative, as Xero expects.

1. In Xero choose Accounting > Manual journals > Import.
2. Upload the file. Xero groups rows by narration and date into one journal per day.
3. Fix any account code Xero does not recognise (put the Xero account code in the mapping), then Import and post.

Tax rates are left blank, so each account's default tax rate applies. Check the result if your sales accounts carry a default tax.
