# Time clock

Staff and volunteers clock in and out with their PIN. Off by default: turn on the `timeClock` feature in Settings.

```json
{ "features": { "timeClock": true } }
```

Optional store settings (`settings.config`): `overtimeHoursPerWeek` (null or unset = no overtime flag) and `timeClockMaxShiftHours` (default 16).

## At the register

On the lock screen, press **Time clock: clock in, clock out, breaks**. Pick Clock in, Clock out, Start break or End break, then enter your PIN and press Submit. The screen says who was recorded, or why not (already clocked in, not clocked in, already on a break, not on a break, PIN not recognised, PIN locked). No sign-on is needed; the paired register and the PIN are enough.

When clocking in you can add an event name and tick **Volunteer hours**. Press **Back to sign on** to return to the normal PIN pad.

A punch left open longer than the cutoff is closed by the server and marked **Auto-closed** so a manager can review it.

## Volunteer hours

Volunteers punch exactly like staff, with Volunteer hours ticked at clock-in. In Admin, Time Clock:

- **Hours by event** totals worked time per event name, with the volunteer share in its own column. Entries with no event name fall under "No event".
- The entries table marks volunteers, and the CSV has a Volunteer column, so a report for a funder or a church council can be filtered to volunteers only.

## Reviewing hours (Admin, Time Clock)

Needs `timeclock:read` to see everyone; without it you only see your own. Pick a person and a date range (blank = this week). The server widens any range to whole Monday-start weeks, so each week's overtime is never cut in half. Times show in the store timezone. Overtime is counted per person per week.

## Correcting a punch

Needs `timeclock:write`. Press **Edit** on an entry, change the clock-in or clock-out (store timezone), give a reason (3 characters or more), and have a supervisor enter their PIN. A person cannot approve a change to their own hours. The change, the reason and the approver are recorded in the audit log. Refusals shown in the dialog: the change would overlap another entry, a break would fall outside the shift, a punch cannot be in the future, clock-out must be after clock-in.

## CSV export

**Export CSV** downloads the entries currently on screen, one row per entry:

`Name, Date, Clock in, Clock out, Break minutes, Worked hours, Event, Volunteer, Auto-closed`

Times are in the store timezone, worked hours are decimal hours, and a still-open entry has a blank clock-out. Text cells that begin with `=`, `+`, `-`, `@`, a tab or a carriage return are prefixed with a single quote so a spreadsheet cannot run them as formulas.

Check your local rules for overtime, breaks and volunteer records; the time clock does not decide what is owed.
