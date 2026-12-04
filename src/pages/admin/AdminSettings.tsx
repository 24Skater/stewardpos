import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useQueryClient } from '@tanstack/react-query';
import { adminApi, terminalApi } from '@/lib/api';
import { queryKeys } from '@/hooks/queries';
import type {
  PaymentMethodsConfig,
  Settings,
  TerminalCredentials,
} from '@/lib/api';
import { Save, Store, Shield, Database, RefreshCw, CreditCard, Banknote, Smartphone } from 'lucide-react';
import AdminLayout from '@/components/AdminLayout';
import BrandingSettings from '@/components/settings/BrandingSettings';
import EmailSettings from '@/components/settings/EmailSettings';
import SmsSettings from '@/components/settings/SmsSettings';
import DonationSettings from '@/components/settings/DonationSettings';
import TenderTypesManager from '@/components/settings/TenderTypesManager';
import { useToast } from '@/hooks/use-toast';
import { getErrorMessage } from '@/lib/errors';
import { FEATURES } from '@/lib/features';

const CARD_PROVIDERS = [
  { value: 'square', label: 'Square' },
  { value: 'stripe', label: 'Stripe Terminal' },
  { value: 'clover', label: 'Clover' },
  { value: 'paypal', label: 'PayPal Here' },
  { value: 'dejavoo', label: 'Dejavoo' },
  { value: 'verifone', label: 'Verifone' },
  { value: 'generic', label: 'Generic / Other' },
];

const timezones = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Anchorage',
  'Pacific/Honolulu',
  'Europe/London',
  'Europe/Paris',
  'Europe/Berlin',
  'Asia/Tokyo',
  'Asia/Shanghai',
  'Asia/Singapore',
  'Australia/Sydney',
];

type TipCap = NonNullable<NonNullable<Settings['config']>['tipCustomCap']>;
const DEFAULT_TIP_CAP: TipCap = { type: 'percent', bps: 10000 };
const TIP_CAP_MAX_PERCENT = 500;
const TIP_CAP_MAX_DOLLARS = 10000;

/** What the most a customer or cashier may type as a custom tip: a share of the sale, a fixed amount, or no limit. */
function TipCapCard({ cap = DEFAULT_TIP_CAP, onChange }: { cap?: TipCap; onChange: (cap: TipCap) => void }) {
  const shown = cap.type === 'percent' ? cap.bps / 100 : cap.type === 'fixed' ? cap.cents / 100 : '';
  const setType = (type: TipCap['type']) =>
    onChange(type === 'percent' ? { type, bps: 10000 } : type === 'fixed' ? { type, cents: 500 } : { type });
  const setAmount = (raw: string) => {
    const amount = Math.max(0, parseFloat(raw) || 0);
    if (cap.type === 'percent') onChange({ type: 'percent', bps: Math.round(Math.min(amount, TIP_CAP_MAX_PERCENT) * 100) });
    if (cap.type === 'fixed') onChange({ type: 'fixed', cents: Math.round(Math.min(amount, TIP_CAP_MAX_DOLLARS) * 100) });
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Custom tip limit</CardTitle>
        <CardDescription>
          The most a custom tip amount can be, on the register and on the customer display. Preset percentages are not affected.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-2">
          <Label htmlFor="tip-cap-type">Limit</Label>
          <select
            id="tip-cap-type"
            value={cap.type}
            onChange={(e) => setType(e.target.value as TipCap['type'])}
            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          >
            <option value="percent">Percent of the sale before tax</option>
            <option value="fixed">Fixed amount</option>
            <option value="none">No limit</option>
          </select>
        </div>
        {cap.type !== 'none' && (
          <div className="space-y-2">
            <Label htmlFor="tip-cap-value">{cap.type === 'percent' ? 'Percent of the sale' : 'Amount ($)'}</Label>
            <Input
              id="tip-cap-value"
              type="number"
              min={0}
              max={cap.type === 'percent' ? TIP_CAP_MAX_PERCENT : TIP_CAP_MAX_DOLLARS}
              step={cap.type === 'percent' ? 1 : 0.01}
              value={shown}
              onChange={(e) => setAmount(e.target.value)}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function AdminSettings() {
  const [settings, setSettings] = useState<Settings>({
    taxRateDefault: 0.08,
    storeName: '',
    storeEmail: '',
    storePhone: '',
    timezone: 'UTC',
    config: {
      authMethods: {
        local: true,
        google: false,
        oidc: false,
      },
      demoMode: false,
      paymentMethods: {
        cash: { enabled: true },
        zelle: { enabled: false, destination: '' },
        card: { enabled: false, provider: 'square' },
      },
    },
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [terminalCreds, setTerminalCreds] = useState<TerminalCredentials>({});
  const [credentialsStored, setCredentialsStored] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [discoveringReaders, setDiscoveringReaders] = useState(false);
  const [readers, setReaders] = useState<Array<{ id: string; label: string; status: string }>>([]);

  const { toast } = useToast();
  const queryClient = useQueryClient();

  useEffect(() => {
    loadSettings();
  }, []);

  const loadSettings = async () => {
    try {
      setLoading(true);
      const response = await adminApi.settings.get();
      if (response && response) {
        // Kept whole: a save replaces the stored config, so a key left out here (tip presets, the tip cap)
        // would be erased. The credentials flag is read-only and is not sent back.
        const { terminalCredentialsConfigured: _flag, ...storedConfig } = response.config ?? {};
        setSettings({
          ...settings,
          ...response,
          config: {
            ...storedConfig,
            authMethods: {
              local: true,
              google: false,
              oidc: false,
              ...response.config?.authMethods,
            },
            demoMode: response.config?.demoMode || false,
            paymentMethods: {
              cash: { enabled: true },
              zelle: { enabled: false, destination: '' },
              card: { enabled: false, provider: 'square' },
              ...response.config?.paymentMethods,
            },
          },
        });
        // Credentials are never returned - the server strips them - so the
        // fields start blank. Blank means "keep what is stored"; typing a value
        // rotates it.
        setCredentialsStored(Boolean(response.config?.terminalCredentialsConfigured));
      }
    } catch (error: unknown) {
      console.warn('Could not load settings:', getErrorMessage(error));
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    const publishable = settings.config?.stripePublishableKey?.trim();
    if (publishable && !publishable.startsWith('pk_')) {
      toast({ title: 'Error saving settings', description: 'The Stripe publishable key must start with pk_', variant: 'destructive' });
      return;
    }
    try {
      setSaving(true);
      const payload = {
        ...settings,
        config: {
          ...settings.config,
          // Sent as typed; an empty object tells the server to keep the stored
          // keys rather than clearing them.
          terminalCredentials: terminalCreds,
        },
      };
      await adminApi.settings.update(payload);
      // The brand colour and favicon are applied from the shared settings query,
      // so without this a store saves a new colour and sees the old one until it
      // reloads — which reads as the setting not working.
      await queryClient.invalidateQueries({ queryKey: queryKeys.settings.all });
      toast({ title: 'Settings saved successfully' });
    } catch (error: unknown) {
      toast({
        title: 'Error saving settings',
        description: error instanceof Error ? getErrorMessage(error) : 'Failed to save settings',
        variant: 'destructive',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTestingConnection(true);
    try {
      await terminalApi.test();
      toast({
        title: 'Connection successful',
        description: 'The terminal responded to the test request.',
      });
    } catch (error: unknown) {
      toast({
        title: 'Connection test failed',
        description: error instanceof Error ? getErrorMessage(error) : 'Error',
        variant: 'destructive',
      });
    } finally {
      setTestingConnection(false);
    }
  };

  const handleDiscoverReaders = async () => {
    setDiscoveringReaders(true);
    try {
      // apiClient.get already unwraps the {success,data} envelope.
      const found = await terminalApi.listReaders();
      setReaders(found);
      toast({ title: `Found ${found.length} reader(s)` });
    } catch (error: unknown) {
      toast({
        title: 'Reader discovery failed',
        description: error instanceof Error ? getErrorMessage(error) : 'Error',
        variant: 'destructive',
      });
    } finally {
      setDiscoveringReaders(false);
    }
  };

  const handleResetDatabase = async () => {
    if (!confirm('Are you sure you want to reset the database? This will delete all orders and re-seed products.')) {
      return;
    }

    try {
      setResetting(true);
      const response = await adminApi.resetDatabase();
      toast({ title: 'Database reset successfully' });
    } catch (error: unknown) {
      toast({
        title: 'Error resetting database',
        description: getErrorMessage(error, 'Failed to reset database'),
        variant: 'destructive',
      });
    } finally {
      setResetting(false);
    }
  };

  if (loading) {
    return (
      <AdminLayout>
        <div className="p-8 flex items-center justify-center">
          <p className="text-muted-foreground">Loading settings...</p>
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <div className="p-8">
        <div className="flex justify-between items-center mb-6">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Settings</h1>
            <p className="text-muted-foreground">Configure store and application settings</p>
          </div>
          <Button onClick={handleSave} disabled={saving}>
            <Save className="w-4 h-4 mr-2" />
            {saving ? 'Saving...' : 'Save Settings'}
          </Button>
        </div>

        <Tabs defaultValue="general" className="space-y-4">
          <TabsList>
            <TabsTrigger value="general">General</TabsTrigger>
            <TabsTrigger value="branding">Branding</TabsTrigger>
            <TabsTrigger value="features">Features</TabsTrigger>
            <TabsTrigger value="payments">Payments</TabsTrigger>
            <TabsTrigger value="email">Email</TabsTrigger>
            <TabsTrigger value="sms">SMS</TabsTrigger>
            <TabsTrigger value="auth">Authentication</TabsTrigger>
            <TabsTrigger value="database">Database</TabsTrigger>
          </TabsList>

          {/* Branding: colour, marks, and receipt wording. */}
          <TabsContent value="branding" className="space-y-4">
            <BrandingSettings
              settings={settings}
              onChange={(patch) => setSettings({ ...settings, ...patch })}
            />
          </TabsContent>

          <TabsContent value="email" className="space-y-4">
            <EmailSettings
              settings={settings}
              onChange={(patch) => setSettings({ ...settings, ...patch })}
            />
          </TabsContent>

          <TabsContent value="sms" className="space-y-4">
            <SmsSettings
              settings={settings}
              onChange={(patch) => setSettings({ ...settings, ...patch })}
            />
          </TabsContent>

          <TabsContent value="features" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle>Features</CardTitle>
                <CardDescription>All features are off until switched on</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {FEATURES.map(({ key, label }) => (
                  <div key={key} className="flex items-center justify-between">
                    <Label htmlFor={`feature-${key}`}>{label}</Label>
                    <Switch
                      id={`feature-${key}`}
                      checked={settings.features?.[key] === true}
                      onCheckedChange={(on) =>
                        setSettings({ ...settings, features: { ...settings.features, [key]: on } })
                      }
                    />
                  </div>
                ))}
              </CardContent>
            </Card>
            {settings.features?.tips === true && (
              <TipCapCard
                cap={settings.config?.tipCustomCap}
                onChange={(tipCustomCap) => setSettings({ ...settings, config: { ...settings.config, tipCustomCap } })}
              />
            )}
            {settings.features?.donations === true && (
              <DonationSettings
                config={settings.config}
                onChange={(patch) => setSettings({ ...settings, config: { ...settings.config, ...patch } })}
              />
            )}
          </TabsContent>

          {/* General Settings */}
          <TabsContent value="general" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Store className="w-5 h-5" />
                  Store Information
                </CardTitle>
                <CardDescription>Basic store details</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="storeName">Store Name</Label>
                  <Input
                    id="storeName"
                    value={settings.storeName}
                    onChange={(e) => setSettings({ ...settings, storeName: e.target.value })}
                    placeholder="Your Store Name"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="storeEmail">Store Email</Label>
                    <Input
                      id="storeEmail"
                      type="email"
                      value={settings.storeEmail}
                      onChange={(e) => setSettings({ ...settings, storeEmail: e.target.value })}
                      placeholder="store@example.com"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="storePhone">Store Phone</Label>
                    <Input
                      id="storePhone"
                      type="tel"
                      value={settings.storePhone}
                      onChange={(e) => setSettings({ ...settings, storePhone: e.target.value })}
                      placeholder="(555) 123-4567"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label>Sales tax</Label>
                    <p className="text-sm text-muted-foreground">
                      Rates, jurisdictions and product classes are set up on the{' '}
                      <Link to="/admin/tax" className="underline">
                        Tax screen
                      </Link>
                      .
                    </p>
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="timezone">Timezone</Label>
                    <Select
                      value={settings.timezone}
                      onValueChange={(value) => setSettings({ ...settings, timezone: value })}
                    >
                      <SelectTrigger id="timezone">
                        <SelectValue placeholder="Select timezone" />
                      </SelectTrigger>
                      <SelectContent>
                        {timezones.map((tz) => (
                          <SelectItem key={tz} value={tz}>
                            {tz.replace(/_/g, ' ')}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </CardContent>
            </Card>

          </TabsContent>

          {/* Payment Methods */}
          <TabsContent value="payments" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <CreditCard className="w-5 h-5" />
                  Payment Methods
                </CardTitle>
                <CardDescription>Enable the payment methods available at the register</CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">

                {/* Cash */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <Banknote className="w-5 h-5 text-muted-foreground" />
                    <div>
                      <Label>Cash</Label>
                      <p className="text-sm text-muted-foreground">Accept physical cash payments</p>
                    </div>
                  </div>
                  <Switch
                    data-testid="cash-toggle"
                    checked={settings.config?.paymentMethods?.cash?.enabled}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        config: {
                          ...settings.config,
                          paymentMethods: {
                            ...settings.config?.paymentMethods,
                            cash: { enabled: checked },
                          },
                        },
                      })
                    }
                  />
                </div>

                {/* Zelle */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <Smartphone className="w-5 h-5 text-muted-foreground" />
                      <div>
                        <Label>Zelle</Label>
                        <p className="text-sm text-muted-foreground">Accept Zelle digital payments</p>
                      </div>
                    </div>
                    <Switch
                      data-testid="zelle-toggle"
                      checked={settings.config?.paymentMethods?.zelle?.enabled}
                      onCheckedChange={(checked) =>
                        setSettings({
                          ...settings,
                          config: {
                            ...settings.config,
                            paymentMethods: {
                              ...settings.config?.paymentMethods,
                              zelle: {
                                ...settings.config?.paymentMethods?.zelle,
                                enabled: checked,
                              },
                            },
                          },
                        })
                      }
                    />
                  </div>
                  {settings.config?.paymentMethods?.zelle?.enabled && (
                    <div className="ml-8 space-y-2">
                      <Label htmlFor="zelleDestination">Zelle Phone / Email</Label>
                      <Input
                        id="zelleDestination"
                        data-testid="zelle-destination"
                        placeholder="(555) 123-4567 or payments@store.com"
                        value={settings.config?.paymentMethods?.zelle?.destination || ''}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            config: {
                              ...settings.config,
                              paymentMethods: {
                                ...settings.config?.paymentMethods,
                                zelle: {
                                  ...settings.config?.paymentMethods?.zelle,
                                  destination: e.target.value,
                                },
                              },
                            },
                          })
                        }
                      />
                      <p className="text-xs text-muted-foreground">Shown to cashier at checkout so they can display it to the customer</p>
                    </div>
                  )}
                </div>

                {/* Credit / Debit Card */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <CreditCard className="w-5 h-5 text-muted-foreground" />
                      <div>
                        <Label>Credit / Debit Card</Label>
                        <p className="text-sm text-muted-foreground">Accept card payments via a card reader</p>
                      </div>
                    </div>
                    <Switch
                      data-testid="card-toggle"
                      checked={settings.config?.paymentMethods?.card?.enabled}
                      onCheckedChange={(checked) =>
                        setSettings({
                          ...settings,
                          config: {
                            ...settings.config,
                            paymentMethods: {
                              ...settings.config?.paymentMethods,
                              card: {
                                ...settings.config?.paymentMethods?.card,
                                enabled: checked,
                              },
                            },
                          },
                        })
                      }
                    />
                  </div>
                  {settings.config?.paymentMethods?.card?.enabled && (
                    <div className="ml-8 space-y-2">
                      <Label htmlFor="cardProvider">Card Reader Provider</Label>
                      <Select
                        value={settings.config?.paymentMethods?.card?.provider || 'square'}
                        onValueChange={(value) =>
                          setSettings({
                            ...settings,
                            config: {
                              ...settings.config,
                              paymentMethods: {
                                ...settings.config?.paymentMethods,
                                card: {
                                  ...settings.config?.paymentMethods?.card,
                                  provider: value,
                                },
                              },
                            },
                          })
                        }
                      >
                        <SelectTrigger data-testid="card-provider-select">
                          <SelectValue placeholder="Select provider" />
                        </SelectTrigger>
                        <SelectContent>
                          {CARD_PROVIDERS.map((p) => (
                            <SelectItem key={p.value} value={p.value}>
                              {p.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">Used for labeling orders only — process payment on the reader, then confirm here</p>

                      {/* Terminal Credentials */}
                      <div className="mt-4 space-y-4 border-t pt-4">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <Label className="text-sm font-medium">Terminal Credentials</Label>
                            {credentialsStored && (
                              <Badge variant="secondary" className="font-normal">
                                Saved
                              </Badge>
                            )}
                          </div>
                          <div className="flex gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={handleDiscoverReaders}
                              disabled={discoveringReaders}
                            >
                              {discoveringReaders ? 'Discovering...' : 'Discover Readers'}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={handleTestConnection}
                              disabled={testingConnection}
                            >
                              {testingConnection ? 'Testing...' : 'Test Connection'}
                            </Button>
                          </div>
                        </div>

                        {credentialsStored && (
                          <p className="text-xs text-muted-foreground">
                            Stored keys are never shown. Leave a field blank to keep it; type a new
                            value to replace it.
                          </p>
                        )}

                        {/* Stripe fields */}
                        {settings.config?.paymentMethods?.card?.provider === 'stripe' && (
                          <div className="space-y-3">
                            <div>
                              <Label htmlFor="settings-secret-key">Secret Key</Label>
                              <Input id="settings-secret-key"
                                type="password"
                                placeholder="sk_live_••••••••"
                                value={terminalCreds.stripeSecretKey || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, stripeSecretKey: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-publishable-key">Publishable Key</Label>
                              <Input id="settings-publishable-key"
                                placeholder="pk_live_..."
                                value={settings.config?.stripePublishableKey || ''}
                                onChange={(e) => setSettings({ ...settings, config: { ...settings.config, stripePublishableKey: e.target.value } })}
                              />
                              <p className="mt-1 text-xs text-muted-foreground">Public key (pk_...), used for the membership card form. Never paste the secret key here.</p>
                            </div>
                            <div>
                              <Label htmlFor="settings-terminal-location-id">Terminal Location ID</Label>
                              <Input id="settings-terminal-location-id"
                                placeholder="tml_xxxxxxxxxxxx"
                                value={terminalCreds.stripeTerminalLocationId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, stripeTerminalLocationId: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-reader-id">Reader ID</Label>
                              <Input id="settings-reader-id"
                                placeholder="tmr_xxxxxxxxxxxx"
                                value={terminalCreds.stripeReaderId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, stripeReaderId: e.target.value })}
                              />
                              {readers.length > 0 && (
                                <select
                                  className="mt-1 w-full border rounded px-2 py-1 text-sm"
                                  value={terminalCreds.stripeReaderId || ''}
                                  onChange={(e) => setTerminalCreds({ ...terminalCreds, stripeReaderId: e.target.value })}
                                >
                                  <option value="">Pick a discovered reader</option>
                                  {readers.map((r) => (
                                    <option key={r.id} value={r.id}>{r.label} ({r.status})</option>
                                  ))}
                                </select>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Square fields */}
                        {settings.config?.paymentMethods?.card?.provider === 'square' && (
                          <div className="space-y-3">
                            <div>
                              <Label htmlFor="settings-access-token">Access Token</Label>
                              <Input id="settings-access-token"
                                type="password"
                                placeholder="EAAAxxxxxxxx"
                                value={terminalCreds.squareAccessToken || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, squareAccessToken: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-location-id">Location ID</Label>
                              <Input id="settings-location-id"
                                placeholder="Lxxxxxxxxx"
                                value={terminalCreds.squareLocationId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, squareLocationId: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-device-id">Device ID</Label>
                              <Input id="settings-device-id"
                                placeholder="Dxxxxxxxxx"
                                value={terminalCreds.squareDeviceId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, squareDeviceId: e.target.value })}
                              />
                              {readers.length > 0 && (
                                <select
                                  className="mt-1 w-full border rounded px-2 py-1 text-sm"
                                  value={terminalCreds.squareDeviceId || ''}
                                  onChange={(e) => setTerminalCreds({ ...terminalCreds, squareDeviceId: e.target.value })}
                                >
                                  <option value="">Pick a discovered device</option>
                                  {readers.map((r) => (
                                    <option key={r.id} value={r.id}>{r.label} ({r.status})</option>
                                  ))}
                                </select>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Clover fields */}
                        {settings.config?.paymentMethods?.card?.provider === 'clover' && (
                          <div className="space-y-3">
                            <div>
                              <Label htmlFor="settings-api-token">API Token</Label>
                              <Input id="settings-api-token"
                                type="password"
                                placeholder="••••••••••••"
                                value={terminalCreds.cloverApiToken || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, cloverApiToken: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-merchant-id">Merchant ID</Label>
                              <Input id="settings-merchant-id"
                                placeholder="xxxxxxxxx"
                                value={terminalCreds.cloverMerchantId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, cloverMerchantId: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-device-id-2">Device ID</Label>
                              <Input id="settings-device-id-2"
                                placeholder="xxxxxxxxx"
                                value={terminalCreds.cloverDeviceId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, cloverDeviceId: e.target.value })}
                              />
                            </div>
                          </div>
                        )}

                        {/* Verifone fields */}
                        {settings.config?.paymentMethods?.card?.provider === 'verifone' && (
                          <div className="space-y-3">
                            <div>
                              <Label htmlFor="settings-api-key">API Key</Label>
                              <Input id="settings-api-key"
                                type="password"
                                placeholder="••••••••••••"
                                value={terminalCreds.verifoneApiKey || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, verifoneApiKey: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-merchant-id-2">Merchant ID</Label>
                              <Input id="settings-merchant-id-2"
                                placeholder="xxxxxxxxx"
                                value={terminalCreds.verifoneMerchantId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, verifoneMerchantId: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-terminal-id-ip">Terminal ID / IP</Label>
                              <Input id="settings-terminal-id-ip"
                                placeholder="192.168.1.x or terminal ID"
                                value={terminalCreds.verifoneTerminalId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, verifoneTerminalId: e.target.value })}
                              />
                            </div>
                          </div>
                        )}

                        {/* Dejavoo fields */}
                        {settings.config?.paymentMethods?.card?.provider === 'dejavoo' && (
                          <div className="space-y-3">
                            <div>
                              <Label htmlFor="settings-api-key-2">API Key</Label>
                              <Input id="settings-api-key-2"
                                type="password"
                                placeholder="••••••••••••"
                                value={terminalCreds.dejavooApiKey || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, dejavooApiKey: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-merchant-id-3">Merchant ID</Label>
                              <Input id="settings-merchant-id-3"
                                placeholder="xxxxxxxxx"
                                value={terminalCreds.dejavooMerchantId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, dejavooMerchantId: e.target.value })}
                              />
                            </div>
                            <div>
                              <Label htmlFor="settings-terminal-id">Terminal ID</Label>
                              <Input id="settings-terminal-id"
                                placeholder="xxxxxxxxx"
                                value={terminalCreds.dejavooTerminalId || ''}
                                onChange={(e) => setTerminalCreds({ ...terminalCreds, dejavooTerminalId: e.target.value })}
                              />
                            </div>
                          </div>
                        )}

                        {/* Generic/Manual — no fields */}
                        {(settings.config?.paymentMethods?.card?.provider === 'generic' ||
                          !settings.config?.paymentMethods?.card?.provider) && (
                          <p className="text-sm text-muted-foreground">
                            Generic / Manual mode — auto-approves for testing. No credentials required.
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>

              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-6">
                <TenderTypesManager />
              </CardContent>
            </Card>
          </TabsContent>

          {/* Authentication Settings */}
          <TabsContent value="auth" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Shield className="w-5 h-5" />
                  Authentication Providers
                </CardTitle>
                <CardDescription>Configure login methods</CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="flex items-center justify-between">
                  <div>
                    <Label>Local Authentication</Label>
                    <p className="text-sm text-muted-foreground">Username and password login</p>
                  </div>
                  <Switch
                    checked={settings.config?.authMethods?.local}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        config: {
                          ...settings.config,
                          authMethods: { ...settings.config?.authMethods, local: checked },
                        },
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <Label>Google OAuth</Label>
                    <p className="text-sm text-muted-foreground">Sign in with Google (requires configuration)</p>
                  </div>
                  <Switch
                    checked={settings.config?.authMethods?.google}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        config: {
                          ...settings.config,
                          authMethods: { ...settings.config?.authMethods, google: checked },
                        },
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <Label>OIDC / SSO</Label>
                    <p className="text-sm text-muted-foreground">OpenID Connect (Azure AD, Okta, etc.)</p>
                  </div>
                  <Switch
                    checked={settings.config?.authMethods?.oidc}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        config: {
                          ...settings.config,
                          authMethods: { ...settings.config?.authMethods, oidc: checked },
                        },
                      })
                    }
                  />
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Database Settings */}
          <TabsContent value="database" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Database className="w-5 h-5" />
                  Database Management
                </CardTitle>
                <CardDescription>Database maintenance options</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <Label>Demo Mode</Label>
                    <p className="text-sm text-muted-foreground">Enable demo features and sample data</p>
                  </div>
                  <Switch
                    checked={settings.config?.demoMode}
                    onCheckedChange={(checked) =>
                      setSettings({
                        ...settings,
                        config: { ...settings.config, demoMode: checked },
                      })
                    }
                  />
                </div>

                <div className="border-t pt-4 mt-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <Label className="text-destructive">Reset Database</Label>
                      <p className="text-sm text-muted-foreground">
                        Clear all orders and re-seed product data. This action cannot be undone.
                      </p>
                    </div>
                    <Button
                      variant="destructive"
                      onClick={handleResetDatabase}
                      disabled={resetting}
                    >
                      <RefreshCw className={`w-4 h-4 mr-2 ${resetting ? 'animate-spin' : ''}`} />
                      {resetting ? 'Resetting...' : 'Reset Database'}
                    </Button>
                  </div>
                </div>
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      </div>
    </AdminLayout>
  );
}
