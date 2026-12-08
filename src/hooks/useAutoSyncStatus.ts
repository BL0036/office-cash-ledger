import { useEffect, useState } from 'react';
import { getAutoSyncController } from '../lib/autoSyncRuntime';
import type { AutoSyncStatus } from '../lib/autoSync';

export function useAutoSyncStatus(): AutoSyncStatus {
  const c = getAutoSyncController();
  const [status, setStatus] = useState<AutoSyncStatus>(c.getStatus());
  useEffect(() => {
    setStatus(c.getStatus());
    return c.subscribe(setStatus);
  }, [c]);
  return status;
}
