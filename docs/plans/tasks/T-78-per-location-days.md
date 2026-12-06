# T-78 Per-location days

Tier: sonnet. Review: Y (money: which day a sale counts on). Branch: feat/T-78-per-location-days. Depends: T-74. Source: owner choice 2026-12-05; design decided by council 2026-12-05.

T-74 counts every report day in the store zone (`settings.timezone`). Orgs with locations in different zones want each location's own day. Each order has a register and each register a location; `locations.timezone` is `NOT NULL DEFAULT 'UTC'`, so most locations say UTC because nobody set it. The hourly-by-register report already uses the location zone (`adapters/db/timezoneBucketing.ts`).

## Rule (council decisions)
1. **A sale's day** is a calendar day in its register's location zone, falling back to the store zone when the location has no zone. Sales with no register or location (invoices, online, membership payments) use the store zone. One shared resolver; no report reads a zone any other way.
2. **Inherit by default.** `locations.timezone` becomes nullable with no default; NULL means "use the store zone". The migration sets every existing `'UTC'` location to NULL (nobody chose `'UTC'`; it was the column default, and keeping it where the store is UTC would bring the bug back when the store later sets its real zone). An explicitly set non-UTC zone is kept. A location that really is on UTC can set it again.
3. **Org-wide and filtered reports** count each sale on its own local day, so per-location results always add up to the org-wide total. Query with a padded UTC window (range widened by one day each side, so the `created_at` index is used) and filter by local day in Node, the way T-74 buckets. The 366-day cap applies to the local dates.
4. **The accounting journal and QuickBooks entries stay on the store zone**: one set of books, and days already posted must not move. The reports screen and the accounting screen each show a one-line note that multi-zone orgs' report days and journal days can differ near midnight. When every location inherits (or matches) the store zone, they must agree (test).
5. **Dashboard "today" and exports** use the same per-sale rule as reports: org-wide "today" is each location's own today, summed.
6. **Changing a location's zone** re-counts its past days in reports (not the books). The location edit screen asks for confirmation when the location has sales, saying so. No per-order frozen date.

## Build
- Migration 078 (Postgres) / 075 (SQLite): nullable `locations.timezone`, `'UTC'` to NULL, no default. RLS-safe like earlier migrations.
- Location settings screen: zone picker with "Same as store (<zone>)" as the default choice; validation as in T-74 (unknown zone gives 400); the confirmation in rule 6.
- Shared resolver used by daily bucketing, `parseRange` consumers, the hourly report (NULL now inherits), dashboard, and exports. Days for invoices and other location-less records stay on the store zone.
- Docs: extend "Days and time zones" in `docs/guides/accounting.md`. CHANGELOG line, with a release note that locations left on the old UTC default now follow the store zone, which changes their hourly and daily figures to the correct local ones.

## Not now
Freezing a business date on each order; per-location books or journal; changing drawers or shifts.

## Tests
- Resolver: location zone, NULL location zone, no location, unknown zone.
- Two locations (Los Angeles, New York) with a sale at 23:30 local in each: each counts on its own day; org-wide total equals the sum of the two filtered reports.
- A single-location org whose location was `'UTC'` and store is Los Angeles: after the migration its daily and hourly reports match T-74's.
- Journal and reports agree when all zones match; the 366-day cap on local dates.
- Both adapters; Postgres integration (CI).
