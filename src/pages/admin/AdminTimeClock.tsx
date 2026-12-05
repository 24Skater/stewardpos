import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import AdminLayout from '@/components/AdminLayout';
import { useEditTimeEntry, useTimeEntries } from '@/hooks/queries/useTimeClock';
import { useSession } from '@/hooks/queries/useSession';
import { adminApi } from '@/lib/api';
import { hasPermission } from '@/lib/auth';
import { exportToCSV } from '@/lib/export-core';
import { getErrorMessage } from '@/lib/errors';
import { entriesToCsvRows, formatHours, formatInstant, fromZonedInput, hoursByEvent, toZonedInput } from '@/lib/timeClockFormat';
import type { TimeEntry } from '@/lib/api';

/**
 * Hours by person (per Monday-start store week, with the overtime flag) and by event, the raw
 * entries, supervised edits, and a CSV of the entries on screen. The server widens any range to
 * whole weeks, so the totals here are the ones payroll would use.
 */

const ANY = 'any';

interface EditDialogProps {
  entry: TimeEntry;
  tz: string;
  onClose: () => void;
}

function EditDialog({ entry, tz, onClose }: EditDialogProps) {
  const [clockIn, setClockIn] = useState(toZonedInput(entry.clockInAt, tz));
  const [clockOut, setClockOut] = useState(toZonedInput(entry.clockOutAt, tz));
  const [reason, setReason] = useState('');
  const [supervisorPin, setSupervisorPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const edit = useEditTimeEntry();

  const originalIn = toZonedInput(entry.clockInAt, tz);
  const originalOut = toZonedInput(entry.clockOutAt, tz);

  async function save() {
    setError(null);
    try {
      await edit.mutateAsync({
        id: entry.id,
        body: {
          ...(clockIn && clockIn !== originalIn ? { clockInAt: fromZonedInput(clockIn, tz) } : {}),
          ...(clockOut && clockOut !== originalOut ? { clockOutAt: fromZonedInput(clockOut, tz) } : {}),
          reason: reason.trim(),
          supervisorPin,
        },
      });
      onClose();
    } catch (e) {
      setError(getErrorMessage(e, 'Could not save that change.'));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit hours for {entry.userName ?? 'this person'}</DialogTitle>
          <DialogDescription>
            Times are in the store timezone ({tz}). A supervisor other than {entry.userName ?? 'this person'} must approve with their PIN.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Label htmlFor="tc-in">Clock in</Label>
          <Input id="tc-in" type="datetime-local" value={clockIn} onChange={(e) => setClockIn(e.target.value)} />
          <Label htmlFor="tc-out">Clock out</Label>
          <Input id="tc-out" type="datetime-local" value={clockOut} onChange={(e) => setClockOut(e.target.value)} />
          <Label htmlFor="tc-reason">Reason</Label>
          <Input id="tc-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          <Label htmlFor="tc-pin">Supervisor PIN</Label>
          <Input
            id="tc-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={supervisorPin}
            onChange={(e) => setSupervisorPin(e.target.value.replace(/\D/g, ''))}
          />
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={edit.isPending || reason.trim().length < 3 || supervisorPin.length < 4}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminTimeClock() {
  const [userId, setUserId] = useState(ANY);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [editing, setEditing] = useState<TimeEntry | null>(null);

  const { data: session } = useSession();
  const canEdit = hasPermission(session ?? null, 'timeclock', 'write');
  const { data: users = [] } = useQuery({ queryKey: ['users-for-time-clock'], queryFn: () => adminApi.users.list() });
  const { data, isLoading, isError } = useTimeEntries({
    userId: userId === ANY ? undefined : userId,
    from: from || undefined,
    to: to || undefined,
  });

  const tz = data?.range.timezone ?? 'UTC';
  const entries = data?.entries ?? [];
  const people = data?.people ?? [];
  const events = hoursByEvent(entries);

  // exportToCSV declines an empty list; nothing to download is not an error to hide.
  const exportCsv = () => exportToCSV(entriesToCsvRows(entries, tz), `time-clock-${data?.range.from}-to-${data?.range.to}.csv`);

  return (
    <AdminLayout>
      <div className="space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold">Time clock</h1>
            {data && (
              <p className="text-sm text-muted-foreground">
                {data.range.from} to {data.range.to} ({tz}). Weeks start Monday.
                {data.overtimeHoursPerWeek != null && ` Overtime over ${data.overtimeHoursPerWeek}h a week.`}
              </p>
            )}
          </div>
          <Button variant="outline" onClick={exportCsv} disabled={entries.length === 0}>
            <Download className="mr-2 h-4 w-4" aria-hidden="true" />
            Export CSV
          </Button>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <div>
            <Label>Person</Label>
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger className="w-48" aria-label="Person">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>Everyone</SelectItem>
                {users.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="tc-from">From</Label>
            <Input id="tc-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="tc-to">To</Label>
            <Input id="tc-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>

        {isLoading && <p>Loading hours...</p>}
        {isError && <p role="alert">Could not load hours. Is the time clock turned on in Settings?</p>}

        {data && (
          <>
            <section aria-labelledby="tc-people">
              <h2 id="tc-people" className="mb-2 text-lg font-semibold">
                Hours by person
              </h2>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Total</TableHead>
                    <TableHead>Overtime</TableHead>
                    <TableHead>By week</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {people.map((p) => (
                    <TableRow key={p.userId}>
                      <TableCell>{p.userName}</TableCell>
                      <TableCell>{formatHours(p.minutes)}</TableCell>
                      <TableCell>{p.overtime ? <Badge variant="destructive">{formatHours(p.overtimeMinutes)}</Badge> : '-'}</TableCell>
                      <TableCell>{p.weeks.map((w) => `${w.weekStart}: ${formatHours(w.minutes)}`).join(', ')}</TableCell>
                    </TableRow>
                  ))}
                  {people.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={4}>No hours in this range.</TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
            </section>

            <section aria-labelledby="tc-events">
              <h2 id="tc-events" className="mb-2 text-lg font-semibold">
                Hours by event
              </h2>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Event</TableHead>
                    <TableHead>Total</TableHead>
                    <TableHead>Volunteer</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {events.map((e) => (
                    <TableRow key={e.event}>
                      <TableCell>{e.event}</TableCell>
                      <TableCell>{formatHours(e.minutes)}</TableCell>
                      <TableCell>{formatHours(e.volunteerMinutes)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>

            <section aria-labelledby="tc-entries">
              <h2 id="tc-entries" className="mb-2 text-lg font-semibold">
                Entries
              </h2>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Clock in</TableHead>
                    <TableHead>Clock out</TableHead>
                    <TableHead>Worked</TableHead>
                    <TableHead>Event</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {entries.map((e) => (
                    <TableRow key={e.id}>
                      <TableCell>
                        {e.userName}
                        {e.isVolunteer && <Badge className="ml-2" variant="secondary">Volunteer</Badge>}
                      </TableCell>
                      <TableCell>{formatInstant(e.clockInAt, tz)}</TableCell>
                      <TableCell>
                        {e.clockOutAt ? formatInstant(e.clockOutAt, tz) : 'Still clocked in'}
                        {e.autoClosed && <Badge className="ml-2" variant="outline">Auto-closed</Badge>}
                      </TableCell>
                      <TableCell>{formatHours(e.workedMinutes)}</TableCell>
                      <TableCell>{e.eventLabel ?? ''}</TableCell>
                      <TableCell>
                        {canEdit && (
                          <Button size="sm" variant="outline" onClick={() => setEditing(e)}>
                            Edit
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </section>
          </>
        )}

        {editing && <EditDialog entry={editing} tz={tz} onClose={() => setEditing(null)} />}
      </div>
    </AdminLayout>
  );
}
