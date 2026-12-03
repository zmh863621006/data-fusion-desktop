import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WindowAutoReturnState } from '../../core/hrss/auto-return';
import { WindowAutoReturnControl, WindowAutoReturnStatus, subscribeWindowWorkloadRefresh, windowAutoReturnNeedsRefresh, windowAutoReturnStatusText } from './WindowAutoReturn';

function state(patch: Partial<WindowAutoReturnState> = {}): WindowAutoReturnState {
  return { systemId: 'guangdong-hrss', enabled: false, running: false, status: 'off', lastStartedAt: null,
    lastBatchId: null, lastError: null, eligibleMatterCount: 16, unavailableMatterCount: 2, canEnable: true,
    taskCounts: { queued: 0, running: 0, paused: 0, completed: 0, failed: 0, cancelled: 0, total: 0 }, processedRecords: 0, ...patch };
}

describe('system-scoped annual window auto-return controls', () => {
  it('defaults to off and describes authorized window work without promising to navigate', () => {
    const html = renderToStaticMarkup(<WindowAutoReturnControl state={state()} onToggle={() => {}} />);
    for (const value of ['本系统自动回流设置', '登录后自动回流本年数据', 'aria-checked="false"', '本年 1 月 1 日至今天',
      '已授权、可查询的窗口业务', '在后台依次执行', '自动回流已关闭', '2 项暂不可查询，已跳过']) expect(html).toContain(value);
    expect(html).not.toContain('自动打开'); expect(html).not.toContain('打开已授权');
  });
  it('locks an unavailable switch but permits disabling an enabled configuration', () => {
    const unavailable = renderToStaticMarkup(<WindowAutoReturnControl state={state({ canEnable: false })} onToggle={() => {}} />);
    expect(unavailable).toContain('disabled=""'); expect(unavailable).toContain('相关权限');
    const enabled = renderToStaticMarkup(<WindowAutoReturnControl state={state({ canEnable: false, enabled: true, status: 'waiting-login' })} onToggle={() => {}} />);
    expect(enabled).not.toContain('disabled=""'); expect(enabled).toContain('aria-checked="true"'); expect(enabled).toContain('等待登录');
    const saving = renderToStaticMarkup(<WindowAutoReturnControl state={state()} saving onToggle={() => {}} />);
    expect(saving).toContain('disabled=""'); expect(saving).toContain('aria-busy="true"'); expect(saving).toContain('正在保存');
  });
  it('shows both local runtime states and partial progress without waiting for every task', () => {
    const running = state({ enabled: true, running: true, status: 'running', lastBatchId: 'LOCAL-BATCH', currentMatterName: '测试窗口事项',
      taskCounts: { queued: 12, running: 1, paused: 0, completed: 3, failed: 0, cancelled: 0, total: 16 }, processedRecords: 123 });
    const html = renderToStaticMarkup(<WindowAutoReturnStatus states={[running, state({ systemId: 'shenzhen-integrated-services', enabled: true, status: 'waiting-login' })]} />);
    for (const value of ['广东人社 · 街道办', '深圳一体化', '测试窗口事项', '等待登录', '3 / 16 项完成', '123 条已处理', '无需等待整年任务完成']) expect(html).toContain(value);
    expect(html).not.toContain('LOCAL-BATCH');
    expect(windowAutoReturnStatusText(state({ status: 'completed' }))).toBe('本轮回流已完成');
    expect(windowAutoReturnStatusText(state({ status: 'attention' }))).toContain('待处理');
  });
  it('only recomputes yearly data when tasks finish, not every progress poll or newly queued batch', () => {
    const running = state({ enabled: true, running: true, status: 'running', lastBatchId: 'batch-1',
      taskCounts: { queued: 3, running: 1, paused: 0, completed: 0, failed: 0, cancelled: 0, total: 4 } });
    expect(windowAutoReturnNeedsRefresh([], [running])).toBe(false);
    expect(windowAutoReturnNeedsRefresh([state()], [running])).toBe(false);
    expect(windowAutoReturnNeedsRefresh([running], [{ ...running, processedRecords: 200 }])).toBe(false);
    expect(windowAutoReturnNeedsRefresh([running], [{ ...running, taskCounts: { ...running.taskCounts, queued: 2, completed: 1 } }])).toBe(true);
    expect(windowAutoReturnNeedsRefresh([running], [{ ...running, status: 'completed', running: false }])).toBe(true);
    expect(windowAutoReturnNeedsRefresh([running], [])).toBe(false);
  });
});

describe('local dashboard refresh subscription', () => {
  afterEach(() => vi.useRealTimers());
  it('coalesces allowed local commits and cancels pending work and subscriptions on teardown', () => {
    vi.useFakeTimers();
    let listener: (scope: { systemId: string; matterId: string }) => void = () => {};
    const unsubscribe = vi.fn(), refresh = vi.fn();
    const cleanup = subscribeWindowWorkloadRefresh(callback => { listener = callback; return unsubscribe; }, refresh);
    listener({ systemId: 'oversize-transport', matterId: 'unrelated' });
    listener({ systemId: 'guangdong-hrss', matterId: 'unemployment' });
    vi.advanceTimersByTime(3000); expect(refresh).not.toHaveBeenCalled();
    listener({ systemId: 'guangdong-hrss', matterId: 'startup-training' });
    vi.advanceTimersByTime(1000);
    listener({ systemId: 'shenzhen-integrated-services', matterId: 'window-matter' });
    vi.advanceTimersByTime(1000); expect(refresh).toHaveBeenCalledTimes(1);
    listener({ systemId: 'guangdong-hrss', matterId: 'startup-training' });
    cleanup(); listener({ systemId: 'guangdong-hrss', matterId: 'startup-training' }); vi.advanceTimersByTime(3000);
    expect(refresh).toHaveBeenCalledTimes(1); expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
