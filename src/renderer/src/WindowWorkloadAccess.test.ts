import { afterEach, describe, expect, it, vi } from 'vitest';
import { monitorWindowWorkloadAccess, type WindowWorkloadAccessSnapshot } from './WindowWorkloadAccess';

describe('lightweight independent dashboard permission monitoring', () => {
  afterEach(() => vi.useRealTimers());
  it('does not notify or reload annual data on identical successful polls, but publishes reduced scopes immediately', async () => {
    vi.useFakeTimers();
    const changed = vi.fn(), read = vi.fn(async () => ({ scopeKey: 'both-systems', allowExport: true }));
    const stop = monitorWindowWorkloadAccess(read, changed);
    await vi.advanceTimersByTimeAsync(0);
    expect(changed).toHaveBeenLastCalledWith({ status: 'allowed', scopeKey: 'both-systems', allowExport: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(read).toHaveBeenCalledTimes(4); expect(changed).toHaveBeenCalledTimes(1);
    read.mockResolvedValue({ scopeKey: 'only-hrss', allowExport: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(changed).toHaveBeenLastCalledWith({ status: 'allowed', scopeKey: 'only-hrss', allowExport: false });
    stop();
  });
  it('clears the remembered scope on denial and only retains confirmed scopes across transient failures', async () => {
    vi.useFakeTimers();
    const changed = vi.fn(), read = vi.fn<() => Promise<WindowWorkloadAccessSnapshot>>().mockResolvedValue({ scopeKey: 'authorized', allowExport: true });
    const stop = monitorWindowWorkloadAccess(read, changed);
    await vi.advanceTimersByTimeAsync(0);
    read.mockRejectedValue(new Error('本地数据库暂时繁忙'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(changed).toHaveBeenLastCalledWith({ status: 'unconfirmed', scopeKey: 'authorized', allowExport: false });
    read.mockRejectedValue({ code: 'LICENSE_FEATURE_DENIED' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(changed).toHaveBeenLastCalledWith({ status: 'denied', allowExport: false });
    read.mockRejectedValue(new Error('本地数据库暂时繁忙'));
    await vi.advanceTimersByTimeAsync(5000);
    expect(changed).toHaveBeenLastCalledWith({ status: 'unconfirmed', scopeKey: undefined, allowExport: false });
    read.mockResolvedValue({ scopeKey: 'authorized-again', allowExport: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(changed).toHaveBeenLastCalledWith({ status: 'allowed', scopeKey: 'authorized-again', allowExport: false });
    stop();
  });
  it('serializes slow permission reads and ignores late responses when the window closes', async () => {
    vi.useFakeTimers();
    let resolve!: (value: WindowWorkloadAccessSnapshot) => void;
    const read = vi.fn(() => new Promise<WindowWorkloadAccessSnapshot>(done => { resolve = done; })), changed = vi.fn();
    const stop = monitorWindowWorkloadAccess(read, changed);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(1);
    stop(); resolve({ scopeKey: 'old-window', allowExport: true });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(changed).not.toHaveBeenCalled(); expect(read).toHaveBeenCalledTimes(1);
  });
});
