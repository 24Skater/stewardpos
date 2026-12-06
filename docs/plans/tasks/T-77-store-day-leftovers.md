# T-77 Store-day leftovers: generated dates and file names

Tier: sonnet. Review: N. Branch: fix/T-77-store-day-leftovers. Depends: T-74. Source: owner choice 2026-12-05 (left out of T-74 by agreement).

T-74 made report days, presets and money exports count in the store's time zone (`settings.timezone`). Two kinds of printed date still use the browser's clock or UTC: the "Generated:" line in exported PDFs and CSVs, and the date in export file names (`src/lib/export-utils.ts` and the other `src/lib/export-*.ts` helpers, `AdminExports.tsx`, `AdminReports.tsx`).

## Build
- Every "Generated:" line shows the store-zone date and time, with the zone name, using the existing `formatInstant` / `toDateInput` helpers (`src/lib/report-range.ts`, `src/lib/timeClockFormat.ts`). No new date helper.
- Every export file-name date is the store day (`toDateInput(Date.now(), timeZone)`).
- Exports already receive the store zone (T-74 added `timeZone` to some payloads); pass it to the rest the same way.
- The generated return number (`RET-YYYYMMDD-...`) is an identifier, not a report day: leave it.
- CHANGELOG line. No backend change.

## Tests
- A store in Los Angeles at 23:30 local (07:30 UTC the next day): the "Generated:" line and the file name show the local day, for at least the sales summary, one register report and one `export-utils` report.
- A blank or unknown zone gives UTC.
