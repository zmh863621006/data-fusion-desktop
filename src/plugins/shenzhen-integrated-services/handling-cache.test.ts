import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../../core/errors/app-error';
import { SHENZHEN_MATTERS } from './catalog';
import { queryShenzhenCases } from './query';

const matter = SHENZHEN_MATTERS.find(m => m.id === 'small-enterprise-social-insurance-subsidy')!;
const context = { page: 1, pageSize: 10, filters: { startDate: '2026-12-01', endDate: '2026-12-03' } };
const raw = (extra: Record<string, unknown> = {}) => ({ ywlsh: 'PROCESS', lsh: 'APPLICATION', sxid: matter.sourceIds[0], sxmc: matter.name,
  ywztmc: '旧单位名称', ywztbh: 'ORG', kqsj: '2026-12-01 08:00:00', bjsj: '2026-12-03 10:00:00', ywzt: '办理成功', dqhj: '9', ...extra });
const logs = [{ logid: 'HISTORY', hjlx: 'shenpi', hjbt: '审批', czr: '原始窗口全名', spr: '原始审批全名', czsj: '20261203100000', spsm: '完整原始办理意见' }];
const client = (row = raw(), history = logs) => ({ list: vi.fn(async () => [row]), handling: vi.fn(async () => history) });

describe('Shenzhen completed handling reuse', () => {
  it('still queries fresh cases, reuses completed history and retains fresh list fields', async () => {
    const first = await queryShenzhenCases(client(), matter, context), second = client(raw({ ywztmc: '最新单位名称' }));
    const result = await queryShenzhenCases(second, matter, { ...context, handlingCache: { load: async () => first.rows[0] } });
    expect(second.list).toHaveBeenCalledTimes(1); expect(second.handling).not.toHaveBeenCalled();
    expect(result.rows[0]).toMatchObject({ subjectName: '最新单位名称', handlingRecordCount: 1, handlingCacheVersion: 1,
      handlingRecords: [{ operator: '原始窗口全名', reviewer: '原始审批全名', opinion: '完整原始办理意见' }] });
  });
  it.each([
    { bjsj: '' }, { dqhj: 'shouli', dqhjmc: '受理', ywzt: '待受理' }, { ywzt: '重新打开' },
    { dqhj: 'shenpi', dqhjmc: '审批' }, { bjsj: '2026-12-03 11:00:00' }, { ywzt: '不予许可' },
    { ywlsh: 'ANOTHER-PROCESS' },
  ])('invalidates incomplete, reopened or changed state before a failed history read: %j', async change => {
    const first = await queryShenzhenCases(client(), matter, context), second = client(raw(change)), invalidate = vi.fn();
    second.handling.mockRejectedValue(new Error('history unavailable'));
    const result = await queryShenzhenCases(second, matter, { ...context, handlingCache: { load: async () => first.rows[0], invalidate } });
    expect(invalidate).toHaveBeenCalledWith(first.rows[0].recordKey); expect(second.handling).toHaveBeenCalledTimes(1);
    expect(result.rows[0]).toMatchObject({ handlingRecordStatus: 'failed' }); expect(result.rows[0]).not.toHaveProperty('handlingCacheFingerprint');
  });
  it('allows complete empty history and refetches a miss or an incomplete snapshot', async () => {
    const first = await queryShenzhenCases(client(raw(), []), matter, context);
    const repeat = client();
    expect((await queryShenzhenCases(repeat, matter, { ...context, handlingCache: { load: async () => first.rows[0] } })).rows[0].handlingRecordCount).toBe(0);
    expect(repeat.handling).not.toHaveBeenCalled();
    for (const cached of [null, { ...first.rows[0], handlingRecordStatus: 'failed' }, { ...first.rows[0], handlingRecordCount: 1 }, { ...first.rows[0], handlingCacheVersion: undefined }]) {
      const fresh = client(); await queryShenzhenCases(fresh, matter, { ...context, handlingCache: { load: async () => cached, invalidate: vi.fn() } });
      expect(fresh.handling).toHaveBeenCalledTimes(1);
    }
  });
  it('stops on account/session switching instead of continuing under another account', async () => {
    const first = await queryShenzhenCases(client(), matter, context), second = client();
    const error = new AppError('REMOTE_REQUEST_FAILED', 'session switched', { reason: 'QUERY_HANDLING_CACHE_SESSION_CHANGED', retryable: false });
    await expect(queryShenzhenCases(second, matter, { ...context, handlingCache: { load: async () => { throw error; } } })).rejects.toBe(error);
    expect(second.handling).not.toHaveBeenCalled(); expect(first.rows[0].handlingCacheVersion).toBe(1);
  });
});
