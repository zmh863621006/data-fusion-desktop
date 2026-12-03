import { useCallback, useEffect, useRef, useState } from 'react';
import { WindowWorkloadPage } from './WindowWorkloadPage';
import type { WindowWorkloadFilters } from '../../core/hrss/window-workload';
import { subscribeWindowWorkloadRefresh, useWindowAutoReturnStates, WINDOW_AUTO_RETURN_SYSTEMS, windowAutoReturnNeedsRefresh } from './WindowAutoReturn';
import type { WindowAutoReturnState } from '../../core/hrss/auto-return';
import { initialWindowWorkloadAccess, monitorWindowWorkloadAccess } from './WindowWorkloadAccess';

const load = (filters: WindowWorkloadFilters) => window.desktopApi.windowWorkload.get(filters);
const exportData = (filters: WindowWorkloadFilters) => window.desktopApi.windowWorkload.export(filters);
const open = () => window.desktopApi.windowWorkload.open();
const close = () => { void window.desktopApi.windowWorkload.close(); };
const folder = (path: string) => window.desktopApi.windowWorkload.openFolder(path);

export function WindowWorkloadEntry({ fullscreenWindow = false, allowExport = true }: { fullscreenWindow?: boolean; allowExport?: boolean }) {
  const [mayExport, setMayExport] = useState(false);
  const [access, setAccess] = useState(initialWindowWorkloadAccess);
  const [refreshToken, setRefreshToken] = useState(0);
  const autoReturnStates = useWindowAutoReturnStates(access.scopeKey ? WINDOW_AUTO_RETURN_SYSTEMS : [], 5000, access.scopeKey);
  const previousCompletion = useRef<WindowAutoReturnState[]>([]);
  const fetchData = useCallback(async (filters: WindowWorkloadFilters) => {
    const data = await load(filters); setMayExport(allowExport && data.allowExport); return data;
  }, [allowExport]);
  useEffect(() => monitorWindowWorkloadAccess(() => window.desktopApi.windowWorkload.access(), setAccess), []);
  useEffect(() => window.desktopApi.records.onChanged
    ? subscribeWindowWorkloadRefresh(window.desktopApi.records.onChanged, () => setRefreshToken(value => value + 1)) : undefined, []);
  useEffect(() => {
    // Empty/unauthorized replies do not themselves indicate that local records changed.
    if (!autoReturnStates.length) return;
    if (windowAutoReturnNeedsRefresh(previousCompletion.current, autoReturnStates)) setRefreshToken(value => value + 1);
    previousCompletion.current = autoReturnStates;
  }, [autoReturnStates]);
  useEffect(() => {
    if (!fullscreenWindow) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreenWindow]);
  return <WindowWorkloadPage load={fetchData} onExport={mayExport && access.status === 'allowed' && access.allowExport ? exportData : undefined} onOpenExport={folder}
    onFullscreen={fullscreenWindow ? undefined : open} onClose={fullscreenWindow ? close : undefined} refreshToken={refreshToken} access={access}
    autoReturnStates={access.status === 'allowed' || access.status === 'unconfirmed' && access.scopeKey ? autoReturnStates : []} />;
}
