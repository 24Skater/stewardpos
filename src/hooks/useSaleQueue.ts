import { useCallback, useEffect, useState } from 'react';
import { toast } from '@/hooks/use-toast';
import { REACHABILITY_EVENT, isServerReachable } from '@/lib/offline/reachability';
import { QUEUE_EVENT, lastSyncAt, listQueue, syncNow, type QueuedSale } from '@/lib/offline/saleQueue';

/** How often a waiting queue is retried when no online event arrives (a shop LAN stays "online" through an internet outage). */
const RETRY_MS = 60_000;

export interface SaleQueueState {
  entries: QueuedSale[];
  /** Entries the server refused; they stay queued until a manager deals with them. */
  flagged: QueuedSale[];
  lastSync: number | null;
}

/** The signed-in org's queued sales, refreshed whenever the queue changes. */
export function useSaleQueue(): SaleQueueState {
  const [entries, setEntries] = useState<QueuedSale[]>([]);
  const [lastSync, setLastSync] = useState<number | null>(lastSyncAt());

  useEffect(() => {
    let live = true;
    const refresh = () => {
      void listQueue()
        .then((list) => live && setEntries(list))
        .catch(() => undefined);
      setLastSync(lastSyncAt());
    };
    refresh();
    window.addEventListener(QUEUE_EVENT, refresh);
    return () => {
      live = false;
      window.removeEventListener(QUEUE_EVENT, refresh);
    };
  }, []);

  return { entries, flagged: entries.filter((e) => e.rejection), lastSync };
}

/** Sync queued sales on app start, when the connection returns, and on a timer while any wait. Mount once. */
export function useSaleQueueSync(): void {
  useEffect(() => {
    const run = () => {
      void syncNow().then((result) => {
        if (result.flagged > 0) {
          toast({
            title: 'A saved sale was not accepted',
            description: 'It is still stored on this device. A manager needs to review it.',
            variant: 'destructive',
          });
        } else if (result.sent > 0) {
          toast({ title: 'Offline sales sent', description: `${result.sent} saved sale${result.sent === 1 ? '' : 's'} synced.` });
        }
      });
    };
    const onReachable = () => {
      if (isServerReachable()) run();
    };
    run();
    window.addEventListener('online', run);
    window.addEventListener(REACHABILITY_EVENT, onReachable);
    const timer = setInterval(run, RETRY_MS);
    return () => {
      window.removeEventListener('online', run);
      window.removeEventListener(REACHABILITY_EVENT, onReachable);
      clearInterval(timer);
    };
  }, []);
}

/** A manual sync: `run` sends the queue now; `syncing` is true until the pass ends. */
export function useSyncNow(): { syncing: boolean; run: () => Promise<void> } {
  const [syncing, setSyncing] = useState(false);
  const run = useCallback(async () => {
    setSyncing(true);
    try {
      await syncNow();
    } finally {
      setSyncing(false);
    }
  }, []);
  return { syncing, run };
}
