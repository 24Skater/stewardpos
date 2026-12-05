import { Wifi, WifiOff } from 'lucide-react';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useSaleQueue } from '@/hooks/useSaleQueue';
import SyncNowButton from './SyncNowButton';

function formatSync(at: number | null): string {
  return at ? new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'never';
}

/** Online/offline state, queued sales and last sync, in text plus icon, never colour alone. */
export default function ConnectionIndicator() {
  const online = useOnlineStatus();
  const { entries, flagged, lastSync } = useSaleQueue();
  const Icon = online ? Wifi : WifiOff;
  return (
    <div className="relative flex items-center gap-2">
      <div
        role="status"
        className={`flex items-center gap-1 rounded-md border px-2 text-sm font-medium ${
          online ? 'border-border bg-background text-muted-foreground' : 'border-destructive bg-destructive/10 text-destructive'
        }`}
      >
        <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{online ? 'Online' : 'Offline - showing saved prices'}</span>
        {entries.length > 0 && (
          <span>
            {` - ${entries.length} unsynced sale${entries.length === 1 ? '' : 's'}`}
            {flagged.length > 0 && `, ${flagged.length} need${flagged.length === 1 ? 's' : ''} review`}
          </span>
        )}
        <span>{` - Last sync: ${formatSync(lastSync)}`}</span>
      </div>
      {entries.length > 0 && <SyncNowButton />}
      {flagged.length > 0 && (
        <details className="relative">
          <summary className="cursor-pointer rounded-md border border-destructive px-2 text-sm font-medium text-destructive">Refused sales</summary>
          <ul className="absolute right-0 z-50 mt-1 w-80 space-y-2 rounded-md border bg-background p-3 text-sm shadow-md">
            {flagged.map((e) => (
              <li key={e.idempotencyKey}>
                <span className="font-medium">${(e.shownTotalCents / 100).toFixed(2)}</span>
                {` at ${new Date(e.offlineCreatedAt).toLocaleString()}: `}
                {e.rejection?.message}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
