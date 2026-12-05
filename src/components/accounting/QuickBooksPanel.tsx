import { useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { accountingApi } from '@/lib/api';
import type { QboEnvironment, QboStatus } from '@/lib/api';
import { getErrorMessage } from '@/lib/errors';

const SELECT_CLASS = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';

/** What the callback left in the address when it sent the browser back here. */
function returnNotice(): { ok: boolean; text: string } | null {
  const params = new URLSearchParams(window.location.search);
  const outcome = params.get('qbo');
  if (outcome === 'connected') return { ok: true, text: 'QuickBooks is connected. The account mapping below was pre-filled where your chart matched.' };
  if (outcome === 'error') return { ok: false, text: params.get('reason') ?? 'QuickBooks could not be connected.' };
  return null;
}

function KeysForm({ status, onError }: { status: QboStatus; onError: (message: string) => void }) {
  const client = useQueryClient();
  const [clientId, setClientId] = useState(status.clientId ?? '');
  const [clientSecret, setClientSecret] = useState('');
  const [environment, setEnvironment] = useState<QboEnvironment>(status.environment);
  const save = useMutation({
    mutationFn: () => accountingApi.qboSaveCredentials({ clientId: clientId.trim(), clientSecret: clientSecret.trim(), environment }),
    onSuccess: () => {
      setClientSecret('');
      return client.invalidateQueries({ queryKey: ['accounting', 'qbo'] });
    },
    onError: (e) => onError(getErrorMessage(e)),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
      <div className="space-y-1">
        <Label htmlFor="qbo-env">Intuit keys</Label>
        <select id="qbo-env" className={SELECT_CLASS} value={environment} onChange={(e) => setEnvironment(e.target.value as QboEnvironment)}>
          <option value="sandbox">Sandbox (Development keys)</option>
          <option value="production">Production keys</option>
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="qbo-client-id">Client ID</Label>
        <Input id="qbo-client-id" value={clientId} onChange={(e) => setClientId(e.target.value)} maxLength={255} autoComplete="off" />
      </div>
      <div className="space-y-1">
        <Label htmlFor="qbo-client-secret">Client secret</Label>
        <Input
          id="qbo-client-secret"
          type="password"
          value={clientSecret}
          placeholder={status.secretSaved ? 'Saved; leave blank to keep' : ''}
          onChange={(e) => setClientSecret(e.target.value)}
          maxLength={255}
          autoComplete="off"
        />
      </div>
      <div className="sm:col-span-3">
        <Button type="submit" disabled={!clientId.trim() || (!clientSecret.trim() && !status.secretSaved) || save.isPending}>
          Save keys
        </Button>
      </div>
    </form>
  );
}

/** Guided QuickBooks Online setup: keys, the redirect URI to paste into Intuit, then Connect. */
export default function QuickBooksPanel() {
  const client = useQueryClient();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [notice] = useState(returnNotice);
  const status = useQuery({ queryKey: ['accounting', 'qbo'], queryFn: accountingApi.qboStatus });
  const refresh = () => client.invalidateQueries({ queryKey: ['accounting'] });
  const connect = useMutation({
    mutationFn: accountingApi.qboConnect,
    onSuccess: ({ authorizeUrl }) => window.location.assign(authorizeUrl),
    onError: (e) => setError(getErrorMessage(e)),
  });
  const test = useMutation({
    mutationFn: accountingApi.qboTest,
    onSuccess: (r) => (r.ok ? (setError(''), setMessage(r.message)) : (setMessage(''), setError(r.message))),
    onError: (e) => setError(getErrorMessage(e)),
  });
  const disconnect = useMutation({
    mutationFn: accountingApi.qboDisconnect,
    onSuccess: refresh,
    onError: (e) => setError(getErrorMessage(e)),
  });

  const s = status.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          QuickBooks Online {s?.connected && <Badge>Connected</Badge>}
        </CardTitle>
        <CardDescription>
          Connect your own Intuit app to post each day to QuickBooks. Step by step: docs/guides/quickbooks-setup.md.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {notice && <p role={notice.ok ? 'status' : 'alert'} className={notice.ok ? 'text-sm' : 'text-sm text-destructive'}>{notice.text}</p>}
        {status.isError && <p role="alert" className="text-sm text-destructive">{getErrorMessage(status.error)}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {message && <p role="status" className="text-sm">{message}</p>}
        {s && (
          <>
            <KeysForm key={`${s.clientId}:${s.environment}`} status={s} onError={setError} />
            <div className="space-y-1">
              <p className="text-sm font-medium">Redirect URI</p>
              <p className="text-sm text-muted-foreground">Add this exact address under Redirect URIs in your Intuit app, then connect.</p>
              <code className="block break-all rounded bg-muted px-2 py-1 text-sm">{s.redirectUri}</code>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button disabled={!s.clientId || !s.secretSaved || connect.isPending} onClick={() => connect.mutate()}>
                {s.connected ? 'Reconnect' : 'Connect to QuickBooks'}
              </Button>
              {s.connected && (
                <>
                  <Button variant="outline" disabled={test.isPending} onClick={() => test.mutate()}>Test connection</Button>
                  <Button variant="outline" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>Disconnect</Button>
                </>
              )}
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
