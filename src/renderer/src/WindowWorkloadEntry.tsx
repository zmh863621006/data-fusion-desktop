import { useCallback, useEffect, useState } from 'react';
import { WindowWorkloadPage } from './WindowWorkloadPage';
import type { WindowWorkloadFilters } from '../../core/hrss/window-workload';

const load = (filters: WindowWorkloadFilters) => window.desktopApi.windowWorkload.get(filters);
const exportData = (filters: WindowWorkloadFilters) => window.desktopApi.windowWorkload.export(filters);
const open = () => window.desktopApi.windowWorkload.open();
const close = () => { void window.desktopApi.windowWorkload.close(); };
const folder = (path: string) => window.desktopApi.windowWorkload.openFolder(path);

export function WindowWorkloadEntry({ fullscreenWindow = false, allowExport = true }: { fullscreenWindow?: boolean; allowExport?: boolean }) {
  const [mayExport, setMayExport] = useState(false);
  const fetchData = useCallback(async (filters: WindowWorkloadFilters) => {
    const data = await load(filters); setMayExport(allowExport && data.allowExport); return data;
  }, [allowExport]);
  useEffect(() => {
    if (!fullscreenWindow) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreenWindow]);
  return <WindowWorkloadPage load={fetchData} onExport={mayExport ? exportData : undefined} onOpenExport={folder}
    onFullscreen={fullscreenWindow ? undefined : open} onClose={fullscreenWindow ? close : undefined} />;
}
