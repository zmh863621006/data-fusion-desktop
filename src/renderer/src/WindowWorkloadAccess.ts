export interface WindowWorkloadAccessSnapshot { scopeKey: string; allowExport: boolean }
export interface WindowWorkloadAccessState {
  status: 'checking' | 'allowed' | 'unconfirmed' | 'denied';
  scopeKey?: string;
  allowExport: boolean;
}
export const initialWindowWorkloadAccess: WindowWorkloadAccessState = { status: 'checking', allowExport: false };

export function isWindowWorkloadAccessError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return /LICENSE_|SYSTEM_NOT_FOUND/.test(code + ' ' + message)
    || /授权.{0,12}(?:过期|失效|变化|不包含|不允许|无效|不足)|(?:当前|没有|缺少).{0,12}(?:授权|权限)|未授权|请先激活/.test(message);
}

/** Poll a small license snapshot, never the yearly records; serialize reads and ignore late replies after close. */
export function monitorWindowWorkloadAccess(read: () => Promise<WindowWorkloadAccessSnapshot>,
  changed: (state: WindowWorkloadAccessState) => void, interval = 5000): () => void {
  let disposed = false, timer: ReturnType<typeof setTimeout> | undefined;
  let current: WindowWorkloadAccessState = initialWindowWorkloadAccess;
  const publish = (next: WindowWorkloadAccessState) => {
    if (current.status === next.status && current.scopeKey === next.scopeKey && current.allowExport === next.allowExport) return;
    current = next; changed(next);
  };
  const poll = async () => {
    try {
      const next = await read();
      if (!disposed) publish({ status: 'allowed', scopeKey: next.scopeKey, allowExport: next.allowExport });
    } catch (error) {
      if (!disposed) publish(isWindowWorkloadAccessError(error)
        ? { status: 'denied', allowExport: false }
        : { status: 'unconfirmed', scopeKey: current.scopeKey, allowExport: false });
    } finally { if (!disposed) timer = setTimeout(() => { void poll(); }, interval); }
  };
  void poll();
  return () => { disposed = true; if (timer) clearTimeout(timer); };
}
