import { describe, expect, it, vi } from 'vitest';
import { handlingCacheFingerprint, markHandlingCache, readCachedHandling } from './handling-cache';

const fingerprint = handlingCacheFingerprint('fixture', ['case', 'closed']);
const current = () => ({ recordKey: 'CASE', unitName: '最新单位名称' });
const snapshot = (history: Record<string, unknown>[] = [{ operator: '窗口原始全名', organization: '测试机构', handledAt: '2026-12-03', step: '审核', action: '通过', result: '通过', opinion: '完整原始意见' }]) => ({
  recordKey: 'CASE', unitName: '旧名称', handlingRecords: history, handlingRecordCount: history.length,
  handlingRecordStatus: 'collected', handlingCacheVersion: 1, handlingCacheFingerprint: fingerprint,
});

describe('account-bound completed handling cache', () => {
  it('keeps current list fields and copies complete original history without masking or sharing mutable references', async () => {
    const saved = snapshot(), cache = { load: vi.fn(async () => saved), invalidate: vi.fn() };
    const row = await readCachedHandling(current(), fingerprint, cache);
    expect(row).toMatchObject({ unitName: '最新单位名称', handlingRecords: [{ operator: '窗口原始全名', opinion: '完整原始意见' }] });
    (row!.handlingRecords as Record<string, unknown>[])[0].operator = '修改';
    expect(saved.handlingRecords[0].operator).toBe('窗口原始全名'); expect(cache.invalidate).not.toHaveBeenCalled();
  });
  it('allows a fully collected empty history with explicit source completion evidence', async () => {
    expect(await readCachedHandling(current(), fingerprint, { load: async () => snapshot([]) })).toMatchObject({ handlingRecordCount: 0, handlingRecords: [] });
    const invalidate = vi.fn();
    expect(await readCachedHandling(current(), undefined, { load: vi.fn(), invalidate })).toBeNull();
    expect(invalidate).toHaveBeenCalledExactlyOnceWith('CASE');
  });
  it.each([
    { handlingCacheVersion: undefined }, { handlingCacheFingerprint: 'changed' }, { handlingRecordStatus: 'failed' },
    { handlingRecordStatus: 'skipped-pending' }, { handlingRecordCount: 9 }, { handlingRecords: [{}], handlingRecordCount: 1 },
  ])('invalidates a changed or incomplete cached entry before returning a miss: %j', async change => {
    const invalidate = vi.fn();
    expect(await readCachedHandling(current(), fingerprint, { load: async () => ({ ...snapshot(), ...change }), invalidate })).toBeNull();
    expect(invalidate).toHaveBeenCalledExactlyOnceWith('CASE');
  });
  it('respects the scoped reader miss after an account change and never searches unrelated ledgers', async () => {
    const load = vi.fn(async () => null);
    expect(await readCachedHandling(current(), fingerprint, { load })).toBeNull();
    expect(load).toHaveBeenCalledExactlyOnceWith('CASE');
  });
  it('checks cancellation after the scoped asynchronous read', async () => {
    const abort = new AbortController();
    await expect(readCachedHandling(current(), fingerprint, { load: async () => { abort.abort(); return snapshot(); } }, abort.signal)).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
  });
  it('marks only complete collected snapshots and removes stale metadata when reopened', () => {
    const row: Record<string, unknown> = snapshot();
    markHandlingCache(row, undefined); expect(row).not.toHaveProperty('handlingCacheVersion');
    markHandlingCache(row, fingerprint); expect(row.handlingCacheFingerprint).toBe(fingerprint);
    row.handlingRecordStatus = 'failed'; markHandlingCache(row, fingerprint); expect(row).not.toHaveProperty('handlingCacheFingerprint');
  });
});
