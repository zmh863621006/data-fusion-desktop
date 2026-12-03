import { useEffect, useRef, useState } from 'react';
import type { WindowAutoReturnState } from '../../core/hrss/auto-return';
import { isHrssStreetMatter } from '../../core/hrss/matter-scopes';
import { AppIcon } from './AppIcon';
import './WindowAutoReturn.css';

export const WINDOW_AUTO_RETURN_SYSTEMS = ['guangdong-hrss', 'shenzhen-integrated-services'] as const;
const systemName = (id: string) => id === 'guangdong-hrss' ? '广东人社 · 街道办' : '深圳一体化';
const count = (value: number | undefined) => Math.max(0, value ?? 0).toLocaleString('zh-CN');
const accessDenied = (cause: unknown) => /LICENSE_|SYSTEM_NOT_FOUND|无权|未授权|授权|权限/.test(cause instanceof Error ? cause.message : String(cause));

export function windowAutoReturnStatusText(state: WindowAutoReturnState): string {
  if (state.status === 'waiting-login') return '等待登录';
  if (state.status === 'starting') return state.lastMessage || '正在准备本年回流';
  if (state.status === 'running') return state.currentMatterName ? `正在回流 · ${state.currentMatterName}` : '正在按顺序回流';
  if (state.status === 'completed') return '本轮回流已完成';
  if (state.status === 'attention') return state.lastMessage || '本轮回流有事项待处理';
  return '自动回流已关闭';
}

/** Only the local runtime state is polled. This hook never accesses a source system. */
export function useWindowAutoReturnStates(systemIds: readonly string[], interval = 5000) {
  const [states, setStates] = useState<WindowAutoReturnState[]>([]);
  const idsKey = systemIds.join('|');
  useEffect(() => {
    let disposed = false, timer: ReturnType<typeof setTimeout> | undefined;
    const ids = idsKey.split('|').filter(id => WINDOW_AUTO_RETURN_SYSTEMS.includes(id as typeof WINDOW_AUTO_RETURN_SYSTEMS[number]));
    const poll = async () => {
      const results = await Promise.allSettled(ids.map(id => Promise.resolve().then(() => window.desktopApi.windowAutoReturn.state(id))));
      if (disposed) return;
      setStates(previous => results.flatMap((result, index) => {
        if (result.status === 'fulfilled') return [result.value];
        // A temporary local read error should not collapse a status strip or move the page.
        return accessDenied(result.reason) ? [] : previous.filter(item => item.systemId === ids[index]);
      }));
      timer = setTimeout(() => { void poll(); }, interval);
    };
    void poll();
    return () => { disposed = true; if (timer) clearTimeout(timer); };
  }, [idsKey, interval]);
  return states;
}

export function WindowAutoReturnPanel({ systemId, sessionStatus, initialState }: {
  systemId: string; sessionStatus?: string; initialState?: WindowAutoReturnState;
}) {
  const [state, setState] = useState<WindowAutoReturnState | null>(initialState ?? null);
  const [reading, setReading] = useState(!initialState), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const generation = useRef(0), savingRef = useRef(false), mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    let disposed = false, timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const current = ++generation.current;
      if (!savingRef.current) {
        try {
          const next = await window.desktopApi.windowAutoReturn.state(systemId);
          if (!disposed && current === generation.current && !savingRef.current) { setState(next); setError(''); }
        } catch {
          if (!disposed && current === generation.current && !savingRef.current) setError('自动回流设置暂时无法读取，请稍后重试。');
        } finally { if (!disposed && current === generation.current) setReading(false); }
      }
      if (!disposed) timer = setTimeout(() => { void poll(); }, 5000);
    };
    void poll();
    return () => { disposed = true; mounted.current = false; generation.current++; if (timer) clearTimeout(timer); };
  }, [systemId, sessionStatus]);
  const toggle = async () => {
    if (!state || savingRef.current || !state.canEnable && !state.enabled) return;
    savingRef.current = true; generation.current++; setSaving(true); setError('');
    try {
      const next = await window.desktopApi.windowAutoReturn.save(systemId, !state.enabled);
      if (mounted.current) setState(next);
    } catch { if (mounted.current) setError('设置未保存，请重试。'); }
    finally { savingRef.current = false; if (mounted.current) setSaving(false); }
  };
  return <WindowAutoReturnControl state={state} reading={reading} saving={saving} error={error} onToggle={() => { void toggle(); }} />;
}

export function WindowAutoReturnControl({ state, reading = false, saving = false, error = '', onToggle }: {
  state: WindowAutoReturnState | null; reading?: boolean; saving?: boolean; error?: string; onToggle(): void;
}) {
  const enabled = state?.enabled === true;
  return <section className="window-auto-return" aria-label="本系统自动回流设置" aria-busy={reading || saving}>
    <div className="war-heading"><div className="war-copy"><h2>登录后自动回流本年数据</h2><p>仅回流已授权、可查询的窗口业务，从本年 1 月 1 日至今天在后台依次执行。已打开的窗口人员看板会同步刷新。</p></div>
      <button type="button" role="switch" aria-checked={enabled} aria-label="登录后自动回流本年数据" disabled={reading || saving || !state || !state.canEnable && !enabled} onClick={onToggle} className="war-switch"><span /></button></div>
    <div className="war-meta" role="status"><span className={`war-status ${state?.running ? 'running' : ''}`}><i />{reading ? '正在读取设置…' : saving ? '正在保存…' : state ? windowAutoReturnStatusText(state) : '暂未读取设置'}</span>
      {state && <span>{count(state.eligibleMatterCount)} 项可自动回流{state.unavailableMatterCount > 0 ? `，${count(state.unavailableMatterCount)} 项暂不可查询，已跳过` : ''}</span>}
      {state?.running && <span>已处理 {count(state.processedRecords)} 条</span>}
      {state && !state.canEnable && !enabled && <span>当前没有可自动回流的窗口业务或相关权限</span>}
      {state?.running && !enabled && <span>后续登录不再自动创建任务，已创建任务可在回流任务中查看</span>}
    </div>{error && <p className="war-error" role="alert">{error}</p>}
  </section>;
}

export function WindowAutoReturnStatus({ states }: { states: readonly WindowAutoReturnState[] }) {
  if (!states.length) return null;
  return <section className="war-dashboard-status" aria-label="窗口业务自动回流状态">{states.map(state => <div key={state.systemId}>
    <span className={`war-status ${state.running ? 'running' : ''}`}><i /><strong>{systemName(state.systemId)}</strong></span>
    <span className="war-dashboard-state" title={windowAutoReturnStatusText(state)}>{windowAutoReturnStatusText(state)}</span>
    {(state.running || state.lastBatchId) && <small>{count(state.taskCounts?.completed)} / {count(state.taskCounts?.total)} 项完成 · {count(state.processedRecords)} 条已处理</small>}
    {state.unavailableMatterCount > 0 && <small>{count(state.unavailableMatterCount)} 项暂不可查询，已跳过</small>}
  </div>)}<p><AppIcon name="database" size={14} />已保存的数据会逐步进入看板，无需等待整年任务完成。</p></section>;
}

/** Coalesce local commits, without delaying indefinitely while a task is producing pages. */
export function subscribeWindowWorkloadRefresh(subscribe: (listener: (scope: { systemId: string; matterId: string }) => void) => () => void,
  refresh: () => void, delay = 2000): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined, disposed = false;
  const unsubscribe = subscribe(scope => {
    if (disposed || !WINDOW_AUTO_RETURN_SYSTEMS.includes(scope.systemId as typeof WINDOW_AUTO_RETURN_SYSTEMS[number]) || timer
      || scope.systemId === 'guangdong-hrss' && !isHrssStreetMatter(scope.matterId)) return;
    timer = setTimeout(() => { timer = undefined; refresh(); }, delay);
  });
  return () => { disposed = true; if (timer) clearTimeout(timer); unsubscribe(); };
}

/** Progress ticks must not recompute the entire yearly dashboard; completed tasks may. */
export function windowAutoReturnNeedsRefresh(previous: readonly WindowAutoReturnState[], next: readonly WindowAutoReturnState[]): boolean {
  return next.some(state => {
    const old = previous.find(item => item.systemId === state.systemId);
    if (!old) return false;
    const done = (item: WindowAutoReturnState) => (item.taskCounts?.completed ?? 0) + (item.taskCounts?.failed ?? 0) + (item.taskCounts?.cancelled ?? 0);
    return state.lastBatchId !== old.lastBatchId ? done(state) > 0
      : done(state) > done(old) || state.status !== old.status && ['completed', 'attention'].includes(state.status);
  });
}
