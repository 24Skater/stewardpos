import { useState } from 'react';
import type { FormEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import AdminLayout from '@/components/AdminLayout';
import { money } from '@/components/reports/SalesReport';
import { useCampaigns, useDeleteCampaign, useSaveCampaign } from '@/hooks/queries';
import { getErrorMessage } from '@/lib/errors';
import type { CampaignFigures } from '@/lib/api';

/** `null` is a new campaign; a figure row is an edit. */
function CampaignDialog({ row, onClose }: { row: CampaignFigures | null; onClose: () => void }) {
  const save = useSaveCampaign();
  const campaign = row?.campaign;
  const [name, setName] = useState(campaign?.name ?? '');
  const [startsOn, setStartsOn] = useState(campaign?.startsOn ?? '');
  const [endsOn, setEndsOn] = useState(campaign?.endsOn ?? '');
  const [goal, setGoal] = useState(campaign?.goalCents ? (campaign.goalCents / 100).toFixed(2) : '');
  const [active, setActive] = useState(campaign?.active ?? true);
  const [failure, setFailure] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFailure(null);
    const goalCents = goal.trim() === '' ? null : Math.round(Number(goal) * 100);
    if (goalCents !== null && (!Number.isInteger(goalCents) || goalCents < 1)) {
      setFailure('The goal must be an amount above zero');
      return;
    }
    // Blank means no value; the server stores null rather than an empty string.
    const body = { name: name.trim(), startsOn: startsOn || null, endsOn: endsOn || null, goalCents, active };
    try {
      await save.mutateAsync({ id: campaign?.id ?? null, body });
      onClose();
    } catch (err: unknown) {
      setFailure(getErrorMessage(err, 'The campaign could not be saved'));
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{campaign ? 'Edit campaign' : 'New campaign'}</DialogTitle>
          <DialogDescription>Dates are days in the store calendar. A sale can only be tagged while the campaign is active and within them.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-1">
            <Label htmlFor="campaign-name">Name</Label>
            <Input id="campaign-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="campaign-start">Starts</Label>
              <Input id="campaign-start" type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="campaign-end">Ends</Label>
              <Input id="campaign-end" type="date" value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="campaign-goal">Goal (optional)</Label>
            <Input id="campaign-goal" inputMode="decimal" placeholder="0.00" value={goal} onChange={(e) => setGoal(e.target.value)} />
          </div>
          <div className="flex items-center gap-2">
            <Switch id="campaign-active" checked={active} onCheckedChange={setActive} />
            <Label htmlFor="campaign-active">Active</Label>
          </div>
          {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
          <Button type="submit" disabled={save.isPending}>Save campaign</Button>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Progress({ row }: { row: CampaignFigures }) {
  const goal = row.campaign.goalCents;
  if (goal === null) return <span className="text-muted-foreground">{money(row.raised)} raised</span>;
  const percent = row.goalPercent ?? 0;
  return (
    <div className="min-w-40">
      <div
        role="progressbar"
        aria-label={`${row.campaign.name} progress to goal`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(percent, 100)}
        className="h-2 overflow-hidden rounded bg-muted"
      >
        <div className="h-full bg-primary" style={{ width: `${Math.min(percent, 100)}%` }} />
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{money(row.raised)} of {money(goal / 100)} ({percent}%)</p>
    </div>
  );
}

export default function AdminCampaigns() {
  const campaigns = useCampaigns();
  const save = useSaveCampaign();
  const remove = useDeleteCampaign();
  const [editing, setEditing] = useState<CampaignFigures | null | undefined>(undefined);
  const [failure, setFailure] = useState<string | null>(null);

  const act = async (run: () => Promise<unknown>, fallback: string) => {
    setFailure(null);
    try {
      await run();
    } catch (err: unknown) {
      setFailure(getErrorMessage(err, fallback));
    }
  };

  return (
    <AdminLayout>
      <div className="p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Campaigns</h1>
            <p className="mb-6 text-muted-foreground">Fundraisers and drives. Tag sales with one to see what it raised, donations included.</p>
          </div>
          <Button onClick={() => setEditing(null)}>Add campaign</Button>
        </div>
        <Card>
          <CardContent className="pt-6">
            {campaigns.error && <p role="alert">{getErrorMessage(campaigns.error, 'The campaigns could not be loaded')}</p>}
            {failure && <p role="alert" className="mb-3 text-sm text-destructive">{failure}</p>}
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Dates</TableHead>
                  <TableHead className="text-right">Orders</TableHead>
                  <TableHead className="text-right">Sales</TableHead>
                  <TableHead className="text-right">Donations</TableHead>
                  <TableHead>Progress</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {campaigns.data?.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">No campaigns yet</TableCell>
                  </TableRow>
                )}
                {campaigns.data?.map((row) => (
                  <TableRow key={row.campaign.id}>
                    <TableCell className="font-medium">
                      {row.campaign.name}{' '}
                      {!row.campaign.active && <Badge variant="secondary">Inactive</Badge>}
                    </TableCell>
                    <TableCell>{[row.campaign.startsOn, row.campaign.endsOn].map((d) => d ?? 'open').join(' to ')}</TableCell>
                    <TableCell className="text-right">{row.orderCount}</TableCell>
                    <TableCell className="text-right">{money(row.netAfterRefunds)}</TableCell>
                    <TableCell className="text-right">{money(row.donations)}</TableCell>
                    <TableCell><Progress row={row} /></TableCell>
                    <TableCell className="space-x-1 whitespace-nowrap">
                      <Button variant="ghost" size="sm" onClick={() => setEditing(row)} aria-label={`Edit ${row.campaign.name}`}>Edit</Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={save.isPending}
                        onClick={() => act(() => save.mutateAsync({ id: row.campaign.id, body: { active: !row.campaign.active } }), 'The campaign could not be changed')}
                        aria-label={`${row.campaign.active ? 'Deactivate' : 'Activate'} ${row.campaign.name}`}
                      >
                        {row.campaign.active ? 'Deactivate' : 'Activate'}
                      </Button>
                      {/* Only a campaign nothing was sold under can go; the server refuses the rest. */}
                      {row.orderCount === 0 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={remove.isPending}
                          onClick={() => act(() => remove.mutateAsync(row.campaign.id), 'The campaign could not be deleted')}
                          aria-label={`Delete ${row.campaign.name}`}
                        >
                          Delete
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        {editing !== undefined && <CampaignDialog row={editing} onClose={() => setEditing(undefined)} />}
      </div>
    </AdminLayout>
  );
}
