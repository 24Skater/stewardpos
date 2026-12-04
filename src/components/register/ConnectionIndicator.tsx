import { Wifi, WifiOff } from 'lucide-react';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useSaleQueue } from '@/hooks/useSaleQueue';

/** Online/offline state in text plus icon, never colour alone. */
export default function ConnectionIndicator() {
  const online = useOnlineStatus();
  const { entries, flagged } = useSaleQueue();
  const Icon = online ? Wifi : WifiOff;
  return (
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
    </div>
  );
}
