import { Wifi, WifiOff } from 'lucide-react';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';

/** Online/offline state in text plus icon, never colour alone. */
export default function ConnectionIndicator() {
  const online = useOnlineStatus();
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
    </div>
  );
}
