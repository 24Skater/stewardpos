import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Download } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import AdminLayout from '@/components/AdminLayout';
import { accountingApi } from '@/lib/api';
import { useSettings, useStoreTimezone } from '@/hooks/queries';
import { shiftDay, toDateInput } from '@/lib/report-range';
import type { AccountMapping, JournalFormat, JournalSourceKind } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';
import QuickBooksPanel from '@/components/accounting/QuickBooksPanel';

const KINDS: Array<{ kind: JournalSourceKind; label: string; hint: string }> = [
  { kind: 'revenue', label: 'Sales', hint: 'by category' },
  { kind: 'discount', label: 'Discounts', hint: '' },
  { kind: 'tip', label: 'Tips payable', hint: '' },
  { kind: 'gift_card_sold', label: 'Gift card liability (sold)', hint: '' },
  { kind: 'donation', label: 'Donations', hint: '' },
  { kind: 'tax', label: 'Sales tax', hint: 'by rate name' },
  { kind: 'tax_included', label: 'Tax included in prices', hint: '' },
  { kind: 'tender', label: 'Tender', hint: 'cash, card, gift_card, store_credit, membership_credit, zelle, other' },
  { kind: 'invoice_payment', label: 'Invoice payments', hint: 'includes membership renewals' },
  { kind: 'refund', label: 'Refunds and returns', hint: '' },
  { kind: 'refund_adjustment', label: 'Refund adjustments', hint: 'restocking fees' },
];
const FORMATS: Array<{ format: JournalFormat; label: string; extension: string }> = [
  { format: 'csv', label: 'General journal CSV', extension: 'csv' },
  { format: 'qbo', label: 'QuickBooks Online (CSV)', extension: 'csv' },
  { format: 'iif', label: 'QuickBooks Desktop (IIF)', extension: 'iif' },
  { format: 'xero', label: 'Xero (CSV)', extension: 'csv' },
];
const SELECT_CLASS = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';
const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const kindLabel = (kind: string) => KINDS.find((k) => k.kind === kind)?.label ?? kind;
const sourceLabel = (kind: string, id: string | null) => (id ? `${kindLabel(kind)}: ${id}` : `${kindLabel(kind)} (all others)`);

/** One mapping row: the account a source posts to, saved on its own. */
function MappingRow({ mapping, onError }: { mapping: AccountMapping; onError: (message: string) => void }) {
  const client = useQueryClient();
  const [ref, setRef] = useState(mapping.accountRef);
  const done = () => client.invalidateQueries({ queryKey: ['accounting'] });
  const save = useMutation({
    mutationFn: () => accountingApi.saveMapping({ sourceKind: mapping.sourceKind, sourceId: mapping.sourceId, accountRef: ref }),
    onSuccess: done,
    onError: (e) => onError(getErrorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: () => accountingApi.deleteMapping(mapping.id),
    onSuccess: done,
    onError: (e) => onError(getErrorMessage(e)),
  });
  const name = sourceLabel(mapping.sourceKind, mapping.sourceId);
  return (
    <TableRow>
      <TableCell>{name}</TableCell>
      <TableCell>
        <Input aria-label={`Account for ${name}`} value={ref} onChange={(e) => setRef(e.target.value)} maxLength={255} />
      </TableCell>
      <TableCell className="space-x-2 text-right">
        <Button size="sm" disabled={!ref.trim() || ref.trim() === mapping.accountRef || save.isPending} onClick={() => save.mutate()}>
          Save
        </Button>
        <Button size="sm" variant="outline" disabled={remove.isPending} onClick={() => remove.mutate()}>
          Remove
        </Button>
      </TableCell>
    </TableRow>
  );
}

function AddMapping({ onError, initial }: { onError: (message: string) => void; initial?: { kind: JournalSourceKind; id: string | null } }) {
  const client = useQueryClient();
  const [kind, setKind] = useState<JournalSourceKind>(initial?.kind ?? 'revenue');
  const [sourceId, setSourceId] = useState(initial?.id ?? '');
  const [accountRef, setAccountRef] = useState('');
  const save = useMutation({
    mutationFn: () => accountingApi.saveMapping({ sourceKind: kind, sourceId: sourceId.trim() || null, accountRef: accountRef.trim() }),
    onSuccess: () => {
      setAccountRef('');
      return client.invalidateQueries({ queryKey: ['accounting'] });
    },
    onError: (e) => onError(getErrorMessage(e)),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-4 sm:items-end">
      <div>
        <Label htmlFor="map-kind">Source</Label>
        <select id="map-kind" className={SELECT_CLASS} value={kind} onChange={(e) => setKind(e.target.value as JournalSourceKind)}>
          {KINDS.map((k) => (
            <option key={k.kind} value={k.kind}>{k.label}</option>
          ))}
        </select>
      </div>
      <div>
        <Label htmlFor="map-id">Category, rate or tender</Label>
        <Input id="map-id" value={sourceId} onChange={(e) => setSourceId(e.target.value)} placeholder="Blank for all others" maxLength={255} />
      </div>
      <div>
        <Label htmlFor="map-ref">Account</Label>
        <Input id="map-ref" value={accountRef} onChange={(e) => setAccountRef(e.target.value)} placeholder="4000 Sales" maxLength={255} />
      </div>
      <Button type="submit" disabled={!accountRef.trim() || save.isPending}>Add mapping</Button>
    </form>
  );
}

export default function AdminAccounting() {
  // The week to the store's today (the zone the journal is cut in), until the user picks days.
  const { isLoading: settingsLoading } = useSettings();
  const timeZone = useStoreTimezone();
  const storeToday = toDateInput(Date.now(), timeZone);
  const [pickedFrom, setFrom] = useState('');
  const [pickedTo, setTo] = useState('');
  const from = pickedFrom || shiftDay(storeToday, -6);
  const to = pickedTo || storeToday;
  const [fileFormat, setFileFormat] = useState<JournalFormat>('csv');
  const [byCampaign, setByCampaign] = useState(false);
  const [error, setError] = useState('');
  const mappings = useQuery({ queryKey: ['accounting', 'mappings'], queryFn: () => accountingApi.mappings() });
  const summary = useQuery({ queryKey: ['accounting', 'summary', from, to], queryFn: () => accountingApi.summary({ from, to }), enabled: !!from && !!to });

  const download = useMutation({
    mutationFn: async () => {
      // Asked for only when ticked, so the default file is the one every importer already knows.
      const split: [boolean] | [] = byCampaign ? [true] : [];
      const blob = await (fileFormat === 'csv' ? accountingApi.journalCsv({ from, to }, ...split) : accountingApi.journalFile(fileFormat, { from, to }, ...split));
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `journal${fileFormat === 'csv' ? '' : `-${fileFormat}`}-${from}-to-${to}.${FORMATS.find((f) => f.format === fileFormat)?.extension}`;
      link.click();
      URL.revokeObjectURL(url);
    },
    onError: (e) => setError(getErrorMessage(e)),
  });

  const days = summary.data?.days ?? [];
  const unmapped = summary.data?.unmapped ?? [];

  return (
    <AdminLayout>
      <div className="space-y-6 p-6">
        <div>
          <h1 className="text-2xl font-bold">Accounting</h1>
          <p className="text-muted-foreground">Map each source of money to an account, then download the daily general journal.</p>
          <p className="text-xs text-muted-foreground">The journal counts days in the store time zone. If your locations are in different time zones, a sale near midnight can fall on a different day in Reports.</p>
        </div>

        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}

        <Card>
          <CardHeader>
            <CardTitle>General journal</CardTitle>
            <CardDescription>Days follow the store time zone. Debits equal credits on every day; at most 366 days.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <Label htmlFor="journal-from">From</Label>
                <Input id="journal-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div>
                <Label htmlFor="journal-to">To</Label>
                <Input id="journal-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
              </div>
              <div>
                <Label htmlFor="journal-format">Format</Label>
                <select id="journal-format" className={SELECT_CLASS} value={fileFormat} onChange={(e) => setFileFormat(e.target.value as JournalFormat)}>
                  {FORMATS.map((f) => (
                    <option key={f.format} value={f.format}>{f.label}</option>
                  ))}
                </select>
              </div>
              <div className="flex items-center gap-2 pb-2">
                <input id="journal-campaigns" type="checkbox" checked={byCampaign} onChange={(e) => setByCampaign(e.target.checked)} />
                <Label htmlFor="journal-campaigns">Split by campaign (adds a Campaign column, QuickBooks class or Xero tracking)</Label>
              </div>
              <Button onClick={() => download.mutate()} disabled={settingsLoading || !from || !to || download.isPending}>
                <Download className="mr-2 h-4 w-4" /> Download
              </Button>
            </div>

            {summary.isError && <p role="alert" className="text-sm text-destructive">{getErrorMessage(summary.error)}</p>}
            {summary.isSuccess && days.length === 0 && <p className="text-sm text-muted-foreground">No activity in this range</p>}
            {days.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead className="text-right">Debits</TableHead>
                    <TableHead className="text-right">Credits</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {days.map((day) => (
                    <TableRow key={day.date}>
                      <TableCell>{day.date}</TableCell>
                      <TableCell className="text-right">{money(day.debitCents)}</TableCell>
                      <TableCell className="text-right">{money(day.creditCents)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {unmapped.length > 0 && (
          <Card className="border-amber-500">
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><AlertTriangle className="h-5 w-5" /> Unmapped sources</CardTitle>
              <CardDescription>These are in the journal as UNMAPPED until you give them an account below.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="space-y-1 text-sm">
                {unmapped.map((u) => (
                  <li key={`${u.sourceKind}:${u.sourceId ?? ''}`}>
                    <Badge variant="outline">Unmapped</Badge> {u.label} ({money(u.cents)})
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        <QuickBooksPanel />

        <Card>
          <CardHeader>
            <CardTitle>Account mapping</CardTitle>
            <CardDescription>
              A source with its own mapping uses it; otherwise the blank-source mapping for its kind. Accounts are the names or numbers your
              bookkeeper uses.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {mappings.isError && <p role="alert" className="text-sm text-destructive">{getErrorMessage(mappings.error)}</p>}
            {mappings.isSuccess && mappings.data.length === 0 && <p className="text-sm text-muted-foreground">No mappings yet</p>}
            {(mappings.data ?? []).length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Source</TableHead>
                    <TableHead>Account</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(mappings.data ?? []).map((m) => (
                    <MappingRow key={`${m.id}:${m.accountRef}`} mapping={m} onError={setError} />
                  ))}
                </TableBody>
              </Table>
            )}
            <AddMapping onError={setError} />
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
}
