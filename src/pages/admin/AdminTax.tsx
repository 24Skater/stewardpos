import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  taxApi,
  type TaxClass,
  type TaxClassKind,
  type TaxJurisdiction,
  type TaxRate,
} from '@/lib/api';
import { Trash2 } from 'lucide-react';
import AdminLayout from '@/components/AdminLayout';
import { useToast } from '@/hooks/use-toast';
import { getErrorMessage } from '@/lib/errors';

const KIND_LABEL: Record<TaxClassKind, string> = {
  rates: 'Uses its own rates',
  taxable: 'Taxed at the default rates',
  exempt: 'Never taxed',
};

/** 8.25 (percent) to 825 (basis points), without float drift. */
const toBps = (percent: string) => Math.round(Number(percent) * 100);
const toPercent = (bps: number) => (bps / 100).toFixed(2);

export default function AdminTax() {
  const [jurisdictions, setJurisdictions] = useState<TaxJurisdiction[]>([]);
  const [rates, setRates] = useState<TaxRate[]>([]);
  const [classes, setClasses] = useState<TaxClass[]>([]);

  const [jurisdictionName, setJurisdictionName] = useState('');
  const [rateName, setRateName] = useState('');
  const [ratePercent, setRatePercent] = useState('');
  const [rateJurisdiction, setRateJurisdiction] = useState('');
  const [className, setClassName] = useState('');
  const [classKind, setClassKind] = useState<TaxClassKind>('rates');
  const [classRateIds, setClassRateIds] = useState<string[]>([]);
  const { toast } = useToast();

  const fail = useCallback(
    (error: unknown, fallback: string) =>
      toast({ title: 'Error', description: getErrorMessage(error, fallback), variant: 'destructive' }),
    [toast]
  );

  const load = useCallback(async () => {
    try {
      const [j, r, c] = await Promise.all([
        taxApi.jurisdictions.list(),
        taxApi.rates.list(),
        taxApi.classes.list(),
      ]);
      setJurisdictions(j);
      setRates(r);
      setClasses(c);
    } catch (error: unknown) {
      fail(error, 'Failed to load tax setup');
    }
  }, [fail]);

  useEffect(() => {
    void load();
  }, [load]);

  /** One place for the try/reload/toast that every write shares. */
  const run = async (action: () => Promise<unknown>, failure: string) => {
    try {
      await action();
      await load();
    } catch (error: unknown) {
      fail(error, failure);
    }
  };

  const addJurisdiction = () => {
    if (!jurisdictionName.trim()) return;
    void run(async () => {
      await taxApi.jurisdictions.create(jurisdictionName.trim());
      setJurisdictionName('');
    }, 'Failed to add jurisdiction');
  };

  const addRate = () => {
    const bps = toBps(ratePercent);
    if (!rateName.trim() || !rateJurisdiction || !Number.isFinite(bps) || bps < 0 || bps > 10000) {
      toast({ title: 'A name, a jurisdiction and a rate from 0 to 100% are required', variant: 'destructive' });
      return;
    }
    void run(async () => {
      await taxApi.rates.create({ jurisdictionId: rateJurisdiction, name: rateName.trim(), rateBps: bps, active: true });
      setRateName('');
      setRatePercent('');
    }, 'Failed to add rate');
  };

  const addClass = () => {
    if (!className.trim()) return;
    void run(async () => {
      await taxApi.classes.create({
        name: className.trim(),
        kind: classKind,
        rateIds: classKind === 'rates' ? classRateIds : [],
      });
      setClassName('');
      setClassRateIds([]);
    }, 'Failed to add class');
  };

  const confirmRemove = (what: string, action: () => Promise<unknown>) => {
    if (!confirm(`Delete this ${what}?`)) return;
    void run(action, `Failed to delete ${what}`);
  };

  const rateLabel = (id: string) => rates.find((r) => r.id === id)?.name ?? id;
  const jurisdictionLabel = (id: string) => jurisdictions.find((j) => j.id === id)?.name ?? '';

  return (
    <AdminLayout>
      <div className="p-8">
        <div className="mb-6">
          <h1 className="text-3xl font-bold text-foreground">Tax</h1>
          <p className="text-muted-foreground">
            Jurisdictions, rates and the classes products are taxed under. Check your local rules.
          </p>
        </div>

        <Tabs defaultValue="rates" className="space-y-6">
          <TabsList>
            <TabsTrigger value="rates">Rates</TabsTrigger>
            <TabsTrigger value="jurisdictions">Jurisdictions</TabsTrigger>
            <TabsTrigger value="classes">Classes</TabsTrigger>
          </TabsList>

          <TabsContent value="rates">
            <Card>
              <CardHeader>
                <CardTitle>Rates</CardTitle>
                <CardDescription>A rate belongs to a jurisdiction. 8.25% is entered as 8.25.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="grid gap-1">
                    <Label htmlFor="rate-name">Rate name</Label>
                    <Input id="rate-name" value={rateName} onChange={(e) => setRateName(e.target.value)} />
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="rate-percent">Rate (%)</Label>
                    <Input
                      id="rate-percent"
                      type="number"
                      step="0.01"
                      min="0"
                      max="100"
                      value={ratePercent}
                      onChange={(e) => setRatePercent(e.target.value)}
                    />
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="rate-jurisdiction">Jurisdiction</Label>
                    <select
                      id="rate-jurisdiction"
                      className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                      value={rateJurisdiction}
                      onChange={(e) => setRateJurisdiction(e.target.value)}
                    >
                      <option value="">Choose one</option>
                      {jurisdictions.map((j) => (
                        <option key={j.id} value={j.id}>
                          {j.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <Button onClick={addRate}>Add rate</Button>
                </div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Jurisdiction</TableHead>
                      <TableHead className="text-right">Rate</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rates.length === 0 ? (
                      <TableRow>
                        <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">
                          No rates yet.
                        </TableCell>
                      </TableRow>
                    ) : (
                      rates.map((rate) => (
                        <TableRow key={rate.id} className={rate.active ? '' : 'opacity-50'}>
                          <TableCell className="font-medium">{rate.name}</TableCell>
                          <TableCell>{jurisdictionLabel(rate.jurisdictionId)}</TableCell>
                          <TableCell className="text-right">{toPercent(rate.rateBps)}%</TableCell>
                          <TableCell>
                            <Badge variant={rate.active ? 'default' : 'secondary'}>
                              {rate.active ? 'Active' : 'Inactive'}
                            </Badge>
                          </TableCell>
                          <TableCell>
                            <div className="flex gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() =>
                                  void run(() => taxApi.rates.update(rate.id, { active: !rate.active }), 'Failed to update rate')
                                }
                              >
                                {rate.active ? 'Deactivate' : 'Activate'}
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Delete rate ${rate.name}`}
                                onClick={() => confirmRemove('rate', () => taxApi.rates.remove(rate.id))}
                              >
                                <Trash2 className="h-4 w-4 text-destructive" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ))
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="jurisdictions">
            <Card>
              <CardHeader>
                <CardTitle>Jurisdictions</CardTitle>
                <CardDescription>The authorities you collect for, such as a state or a county.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-end gap-3">
                  <div className="grid gap-1">
                    <Label htmlFor="jurisdiction-name">Jurisdiction name</Label>
                    <Input
                      id="jurisdiction-name"
                      value={jurisdictionName}
                      onChange={(e) => setJurisdictionName(e.target.value)}
                    />
                  </div>
                  <Button onClick={addJurisdiction}>Add jurisdiction</Button>
                </div>
                <Table>
                  <TableBody>
                    {jurisdictions.map((j) => (
                      <TableRow key={j.id}>
                        <TableCell className="font-medium">{j.name}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Delete jurisdiction ${j.name}`}
                            onClick={() => confirmRemove('jurisdiction and its rates', () => taxApi.jurisdictions.remove(j.id))}
                          >
                            <Trash2 className="h-4 w-4 text-destructive" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="classes">
            <Card>
              <CardHeader>
                <CardTitle>Tax classes</CardTitle>
                <CardDescription>
                  Assign a class to a product in Inventory. Products with none use the Standard class.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex flex-wrap items-end gap-3">
                  <div className="grid gap-1">
                    <Label htmlFor="class-name">Class name</Label>
                    <Input id="class-name" value={className} onChange={(e) => setClassName(e.target.value)} />
                  </div>
                  <div className="grid gap-1">
                    <Label htmlFor="class-kind">Behaviour</Label>
                    <select
                      id="class-kind"
                      className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                      value={classKind}
                      onChange={(e) => setClassKind(e.target.value as TaxClassKind)}
                    >
                      {(Object.keys(KIND_LABEL) as TaxClassKind[]).map((k) => (
                        <option key={k} value={k}>
                          {KIND_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  </div>
                  {classKind === 'rates' && (
                    <fieldset className="flex flex-wrap items-center gap-3">
                      <legend className="sr-only">Rates in this class</legend>
                      {rates.map((r) => (
                        <label key={r.id} className="flex items-center gap-1 text-sm">
                          <Checkbox
                            checked={classRateIds.includes(r.id)}
                            onCheckedChange={(on) =>
                              setClassRateIds((prev) => (on === true ? [...prev, r.id] : prev.filter((x) => x !== r.id)))
                            }
                            aria-label={`Include ${r.name}`}
                          />
                          {r.name}
                        </label>
                      ))}
                    </fieldset>
                  )}
                  <Button onClick={addClass}>Add class</Button>
                </div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Behaviour</TableHead>
                      <TableHead>Rates</TableHead>
                      <TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {classes.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell className="font-medium">{c.name}</TableCell>
                        <TableCell>{KIND_LABEL[c.kind]}</TableCell>
                        <TableCell>{c.rateIds.map(rateLabel).join(', ')}</TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Delete class ${c.name}`}
                            onClick={() => confirmRemove('class', () => taxApi.classes.remove(c.id))}
                          >
                            <Trash2 className="h-4 w-4 text-destructive" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
