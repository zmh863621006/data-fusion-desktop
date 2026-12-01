import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../core/errors/app-error';
import type { QueryCheckpoint } from '../../core/query/types';
import { HRSS_MATTER_BY_ID, type HrssListSource } from './catalog';
import { projectHrssListRecord, queryHrssLedger } from './query';

const matter = HRSS_MATTER_BY_ID.get('unemployment')!;
const now = Date.parse('2026-11-04T04:05:06Z');
const dates = ['2026-11-01', '2026-11-02', '2026-11-03'];
const selection = { page: 1, pageSize: 200, filters: { startDate: dates[0], endDate: dates[1] } };
const raw = (id: string, applyType = '新办') => ({ bce076: id, bce324: id, aac003: '测试人员', boe017Name: applyType });
function journal() {
  const saved = new Map<string, Record<string, unknown>[]>();
  const checkpoint: QueryCheckpoint = {
    load: vi.fn(async day => structuredClone(saved.get(day) ?? null)),
    save: vi.fn(async (day, rows) => { saved.set(day, structuredClone([...rows])); }),
  };
  return { saved, checkpoint };
}
const requestRows = (_source: HrssListSource, params: Record<string, unknown>, _signal?: AbortSignal, countOnly?: boolean) =>
  Promise.resolve({ total: 1, rows: countOnly ? [] : [raw(String(params.bce089Start))] });

describe('失业信息逐日只读续采', () => {
  it('reuses an earlier completed day after a later failure and saves each day separately', async () => {
    const { checkpoint, saved } = journal(), request = vi.fn(requestRows);
    request.mockImplementation(async (source, params, signal, countOnly) => {
      if (params.bce089Start === dates[1]) throw new Error('later source failure');
      return requestRows(source, params, signal, countOnly);
    });
    await expect(queryHrssLedger({ request }, matter, { ...selection, checkpoint }, now)).rejects.toThrow('later source failure');
    expect([...saved.keys()]).toEqual([dates[0]]);
    request.mockReset().mockImplementation(requestRows);
    const result = await queryHrssLedger({ request }, matter, { ...selection, checkpoint }, now);
    expect(result.total).toBe(2);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.every(call => call[1].bce089Start === dates[1])).toBe(true);
    expect(saved.get(dates[0])).toHaveLength(1);
    expect(saved.get(dates[1])).toHaveLength(1);
    expect(saved.get(dates[1])![0].slbh).toBe(dates[1]);
  });

  it('saves zero-result days and skips both count and list requests on retry', async () => {
    const { checkpoint, saved } = journal(), request = vi.fn(async () => ({ total: 0, rows: [] }));
    await queryHrssLedger({ request }, matter, { ...selection, checkpoint }, now);
    expect([...saved.values()]).toEqual([[], []]);
    request.mockClear();
    expect(await queryHrssLedger({ request }, matter, { ...selection, checkpoint }, now)).toMatchObject({ rows: [], total: 0 });
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps the later fields when a fresh day repeats an acceptance number from a cached day', async () => {
    const { checkpoint, saved } = journal();
    saved.set(dates[0], [projectHrssListRecord(matter, matter.sources[0], raw('SAME', '新办'))]);
    const request = vi.fn(async (_source, _params, _signal, countOnly) => ({ total: 1, rows: countOnly ? [] : [raw('SAME', '注销')] }));
    const result = await queryHrssLedger({ request }, matter, { ...selection, checkpoint }, now);
    expect(result.rows).toEqual([expect.objectContaining({ slbh: 'SAME', applyType: '注销' })]);
    expect(saved.get(dates[0])![0].applyType).toBe('新办');
    expect(saved.get(dates[1])![0].applyType).toBe('注销');
  });

  it('does not checkpoint days with an exhausted count or page timeout', async () => {
    const { checkpoint, saved } = journal();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const request = vi.fn(async (_source, params, _signal, countOnly) => {
        if (params.bce089Start === dates[0] || params.bce089Start === dates[1] && !countOnly) {
          throw new AppError('REMOTE_TIMEOUT', '已尝试5次', { attempts: 5, exhausted: true });
        }
        return { total: 1, rows: countOnly ? [] : [raw(String(params.bce089Start))] };
      });
      const selected = { ...selection, filters: { startDate: dates[0], endDate: dates[2] }, checkpoint };
      expect(await queryHrssLedger({ request }, matter, selected, now)).toMatchObject({ total: 1, skippedRequestCount: 2 });
      expect([...saved.keys()]).toEqual([dates[2]]);
      request.mockReset().mockImplementation(requestRows);
      expect(await queryHrssLedger({ request }, matter, selected, now)).toMatchObject({ total: 3 });
      expect(request.mock.calls.map(call => call[1].bce089Start)).toEqual([dates[0], dates[0], dates[1], dates[1]]);
    } finally { warn.mockRestore(); }
  });

  it('checks cancellation after loading a cached day before any source request', async () => {
    const cancel = new AbortController(), request = vi.fn(requestRows);
    const checkpoint: QueryCheckpoint = { load: async () => { cancel.abort(); return []; }, save: vi.fn() };
    await expect(queryHrssLedger({ request }, matter, { ...selection, checkpoint, signal: cancel.signal }, now)).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
    expect(request).not.toHaveBeenCalled();
    expect(checkpoint.save).not.toHaveBeenCalled();
  });

  it('rejects a cached row without a stable business key', async () => {
    const request = vi.fn(requestRows);
    const checkpoint: QueryCheckpoint = { load: async () => [{ recordKey: 'invalid' }], save: vi.fn() };
    await expect(queryHrssLedger({ request }, matter, { ...selection, checkpoint }, now)).rejects.toThrow('稳定业务编号');
    expect(request).not.toHaveBeenCalled();
  });
});
