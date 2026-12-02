import { useState } from 'react';
import { Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { adminApi, type Settings } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { getErrorMessage } from '@/lib/errors';
import { useMailStatus } from './useMailStatus';

type Provider = 'off' | 'platform' | 'smtp' | 'resend' | 'sendgrid' | 'mailgun' | 'postmark';
type Credentials = Record<string, string>;

interface EmailSettingsProps {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
}

interface Field {
  key: string;
  label: string;
  secret?: boolean;
}

const FIELDS: Record<Exclude<Provider, 'off' | 'platform'>, Field[]> = {
  smtp: [
    { key: 'host', label: 'SMTP host' },
    { key: 'port', label: 'Port' },
    { key: 'user', label: 'Username' },
    { key: 'password', label: 'Password', secret: true },
    { key: 'from', label: 'From address' },
  ],
  resend: [
    { key: 'apiKey', label: 'API key', secret: true },
    { key: 'from', label: 'From address' },
  ],
  sendgrid: [
    { key: 'apiKey', label: 'API key', secret: true },
    { key: 'from', label: 'From address' },
  ],
  mailgun: [
    { key: 'apiKey', label: 'API key', secret: true },
    { key: 'domain', label: 'Sending domain' },
    { key: 'region', label: 'Region (blank, or eu)' },
    { key: 'from', label: 'From address' },
  ],
  postmark: [
    { key: 'apiKey', label: 'Server token', secret: true },
    { key: 'from', label: 'From address' },
  ],
};

function currentEntry(settings: Settings): { provider: Provider; credentials: Credentials } {
  const entry = settings.providers?.email;
  if (typeof entry === 'string') return { provider: entry as Provider, credentials: {} };
  const { provider, credentials } = (entry ?? {}) as { provider?: Provider; credentials?: Credentials };
  return { provider: provider ?? 'off', credentials: credentials ?? {} };
}

/** Saved secrets never reach the browser; the server sends a `<field>Configured` flag and a blank field keeps the saved value. */
const isSaved = (credentials: Credentials, key: string) => Boolean((credentials as Record<string, unknown>)[`${key}Configured`]);

/** Email provider choice, credentials, and a test send. */
export default function EmailSettings({ settings, onChange }: EmailSettingsProps) {
  const { toast } = useToast();
  const { provider, credentials } = currentEntry(settings);
  const { hosted, addons } = useMailStatus();
  const [testTo, setTestTo] = useState('');
  const [testing, setTesting] = useState(false);

  const update = (next: { provider?: Provider; credentials?: Credentials }) => {
    const entry = { provider, credentials, ...next };
    onChange({ providers: { ...settings.providers, email: entry } });
  };

  const setField = (key: string, value: string) => {
    const next = { ...credentials };
    next[key] = value;
    update({ credentials: next });
  };

  const sendTest = async () => {
    try {
      setTesting(true);
      const result = await adminApi.email.test(testTo);
      toast({
        title: result.status === 'sent' ? 'Test email sent' : `Test email ${result.status}`,
        description: result.detail,
        variant: result.status === 'failed' ? 'destructive' : 'default',
      });
    } catch (error: unknown) {
      toast({ title: 'Test email failed', description: getErrorMessage(error), variant: 'destructive' });
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="h-5 w-5" />
          Email
        </CardTitle>
        <CardDescription>
          Choose how receipts and notices are sent. Off means nothing is sent. Save before testing.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="email-provider">Provider</Label>
          <Select value={provider} onValueChange={(value) => update({ provider: value as Provider })}>
            <SelectTrigger id="email-provider" className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="off">{hosted ? 'Not set up' : 'Off'}</SelectItem>
              {hosted && <SelectItem value="platform">Platform add-on</SelectItem>}
              <SelectItem value="smtp">SMTP</SelectItem>
              <SelectItem value="sendgrid">SendGrid</SelectItem>
              <SelectItem value="mailgun">Mailgun</SelectItem>
              <SelectItem value="postmark">Postmark</SelectItem>
              <SelectItem value="resend">Resend</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {hosted && (
          <p className="text-sm text-muted-foreground" data-testid="email-addon-state">
            {addons.email ? 'Platform email: Included in your plan.' : 'Platform email: Add it in your account.'}
            {provider === 'off' && ' Email is not set up for this organization, so nothing is sent.'}
            {provider === 'platform' && !addons.email && ' Nothing is sent until the add-on is active.'}
          </p>
        )}

        {provider !== 'off' && provider !== 'platform' && (
          <div className="grid gap-3 md:grid-cols-2">
            {FIELDS[provider].map(({ key, label, secret }) => (
              <div key={key} className="space-y-2">
                <Label htmlFor={`email-${key}`}>{hosted && key === 'from' ? `${label} (required)` : label}</Label>
                <Input
                  id={`email-${key}`}
                  type={secret ? 'password' : 'text'}
                  autoComplete="off"
                  placeholder={secret && isSaved(credentials, key) ? 'Saved - leave blank to keep' : ''}
                  value={credentials[key] ?? ''}
                  onChange={(e) => setField(key, e.target.value)}
                />
              </div>
            ))}
          </div>
        )}

        <div className="flex items-end gap-2">
          <div className="space-y-2">
            <Label htmlFor="email-test-to">Send a test to</Label>
            <Input
              id="email-test-to"
              type="email"
              className="w-72"
              value={testTo}
              onChange={(e) => setTestTo(e.target.value)}
            />
          </div>
          <Button type="button" variant="outline" onClick={() => void sendTest()} disabled={testing || !testTo}>
            {testing ? 'Sending...' : 'Test send'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
