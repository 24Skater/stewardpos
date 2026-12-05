# T-74 Reports and "today" by the store's time zone

Tier: sonnet. Review: Y (money: which day a sale counts on). Branch: feat/T-74-store-timezone-days. Depends: none. Source: owner choice 2026-12-05 (PROPOSED item "Daily reports bucketed by store time zone").

Sales-by-day reports bucket by UTC days in both adapters (`strftime(..., 'unixepoch')` in SQLite, `to_char` on a UTC timestamp in Postgres; see the note in `SQLiteAdapter.ts` near the daily sales query). The frontend builds report ranges as UTC days (`src/lib/report-range.ts`, `export-sales-summary.ts`, `export-register-reports.ts`) and in some screens as browser-local days (`AdminExports.tsx`, `AdminShifts.tsx`). A store behind UTC sees evening sales counted on the next day, and two screens can disagree about the same day. The accounting journal (`services/journal.ts`) and `storeToday` (`services/invoices.ts`) already use the store's time zone; this task makes everything else agree with them.

## Rule
- A "day" is a calendar day in the org's `settings.timezone` (IANA name), the same zone the journal uses, so reports and the books agree. A missing or invalid zone means UTC, as `dateInZone` already does.
- Hourly buckets keep using the register's location time zone (`timezoneBucketing.ts`), as now.

## Build
- **One helper** (backend, next to `dateInZone`) that turns a store-local date range (`YYYY-MM-DD` to `YYYY-MM-DD`, inclusive) into epoch-ms bounds from local midnight to the next local midnight, correct across daylight-saving changes. Every report that takes days uses it.
- **Daily bucketing** in both adapters: bucket by store-local day. Do it the way hourly bucketing already does (fetch `(createdAt, amount)` rows and bucket in Node with `Intl`), so SQLite and Postgres cannot disagree. Keep result shapes unchanged.
- **Report ranges from the frontend**: every report screen and export that picks days sends dates the server resolves in the store's zone, or ms bounds computed from the store's zone (the zone is in the settings payload); pick one approach and use it everywhere. "Today", "Last 7 Days" and "Last 30 Days" are store days. Remove the UTC note in `report-range.ts` and the browser-local `startOfDay` uses.
- **Server-side "today"**: replace remaining UTC `toISOString().slice(0, 10)` "today" uses with `storeToday` where they mean the store's day (for example `services/portfolio.ts`). Leave pure date arithmetic on `YYYY-MM-DD` strings alone.
- **CSV exports** show dates as store-local days.
- Docs: a short "Days and time zones" section in the reports or settings guide; one CHANGELOG line. No migration.

## Not now
Per-location day boundaries for multi-location orgs in different zones; changing how drawers or shifts are opened and closed.

## Tests
- Helper: a Los Angeles store's day across the spring-forward and fall-back dates (23 and 25 hour days), a UTC+13 zone, an invalid zone falls back to UTC.
- Both adapters: a sale at 22:00 Los Angeles time counts on that local day, not the next; totals over a range equal the sum of the days.
- Frontend: presets resolve to store days; screens that used browser-local or UTC days now agree.
- Postgres integration: the daily report for a non-UTC store (CI only).
