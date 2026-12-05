import { Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useSyncNow } from '@/hooks/useSaleQueue';

/** Sends the queued sales now. Disabled while a sync runs or while the server cannot be reached. */
export default function SyncNowButton() {
  const online = useOnlineStatus();
  const { syncing, run } = useSyncNow();
  return (
    <Button variant="outline" size="sm" onClick={() => void run()} disabled={syncing || !online} title={online ? undefined : 'Not connected'}>
      {syncing ? <Loader2 className="w-4 h-4 mr-1 animate-spin" aria-hidden="true" /> : <RefreshCw className="w-4 h-4 mr-1" aria-hidden="true" />}
      {syncing ? 'Syncing...' : 'Sync now'}
    </Button>
  );
}
