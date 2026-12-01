import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import DisplayScreen from '@/components/display/DisplayScreen';
import {
  DISPLAY_CHANNEL,
  DisplayAuthError,
  pairDisplay,
  sendDisplayTip,
  streamDisplay,
  type DisplayView,
} from '@/lib/api';
import type { TipRequest } from '@/lib/tips';

const TOKEN_KEY = 'steward-display-token';
const RECONNECT_MS = 3000;

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage blocked: the screen works until reload, then asks for a new code.
  }
}

function PairForm({ onPaired }: { onPaired: (token: string) => void }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { token } = await pairDisplay(code);
      writeToken(token);
      onPaired(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not pair this screen');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="mx-auto flex h-full max-w-sm flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">Pair this screen</h1>
      <p className="text-sm text-muted-foreground">Enter the code shown under Registers, then Customer display.</p>
      <Input aria-label="Pairing code" autoComplete="off" autoCapitalize="characters" placeholder="ABCD-2345" value={code} onChange={(e) => setCode(e.target.value)} />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" disabled={busy || code.trim() === ''}>Pair</Button>
    </form>
  );
}

/** Live view from the server: reconnects after a drop, and forgets the token once it is revoked. */
function useDisplayStream(token: string | null, onRevoked: () => void): DisplayView | null {
  const [view, setView] = useState<DisplayView | null>(null);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;

    const connect = async () => {
      try {
        await streamDisplay(token, setView, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof DisplayAuthError) {
          writeToken(null);
          onRevoked();
          return;
        }
      }
      if (!controller.signal.aborted) retry = setTimeout(connect, RECONNECT_MS);
    };
    void connect();

    return () => {
      controller.abort();
      clearTimeout(retry);
    };
  }, [token, onRevoked]);

  return view;
}

/** Same-browser fallback: the register window that opened this one posts the server-priced view. No tips. */
function useLocalChannel(enabled: boolean): DisplayView | null {
  const [view, setView] = useState<DisplayView | null>(null);
  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(DISPLAY_CHANNEL);
    channel.onmessage = (event: MessageEvent<DisplayView>) => setView(event.data);
    return () => channel.close();
  }, [enabled]);
  return view;
}

/** /display: the customer-facing screen. `?local=1` follows the register window in this browser instead of pairing. */
export default function CustomerDisplay() {
  const local = new URLSearchParams(window.location.search).get('local') === '1';
  const [token, setToken] = useState<string | null>(() => (local ? null : readToken()));
  const onRevoked = useCallback(() => setToken(null), []);
  const streamed = useDisplayStream(token, onRevoked);
  const channelled = useLocalChannel(local);

  const [tipError, setTipError] = useState<string | null>(null);
  const onTip = useCallback(
    (tip: TipRequest) => {
      if (!token) return;
      setTipError(null);
      sendDisplayTip(token, tip).catch((error: unknown) =>
        setTipError(error instanceof Error ? error.message : 'That tip could not be added')
      );
    },
    [token]
  );

  return (
    <main className="h-screen bg-background text-foreground" aria-label="Customer display">
      {!local && !token ? (
        <PairForm onPaired={setToken} />
      ) : (
        <DisplayScreen view={local ? channelled : streamed} onTip={token ? onTip : undefined} />
      )}
      {tipError && (
        <p role="alert" className="fixed inset-x-0 bottom-4 text-center text-lg text-destructive">{tipError}</p>
      )}
    </main>
  );
}
