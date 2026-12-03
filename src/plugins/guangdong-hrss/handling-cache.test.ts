import { describe, expect, it, vi } from 'vitest';
import { HRSS_MATTER_BY_ID } from './catalog';
import { queryHrssLedger } from './query';
import { hrssHandlingCacheFingerprint, hrssHandlingCacheKey } from './handling-cache';
import { projectTrainingListRecord, HRSS_TRAINING_HANDLING_CONFIG } from './training';
import { AppError } from '../../core/errors/app-error';
import { HandlingCacheStore } from '../../main/query-handling-cache';
import { NodeSqliteDriver } from '../../core/storage/database';
import { canonicalHrssSubsidyRows } from '../../core/hrss/subsidy-identity';

const matter = HRSS_MATTER_BY_ID.get('enterprise-hiring-difficult-personnel-subsidy')!;
const context = { page: 1, pageSize: 200, filters: { startDate: '2026-12-01', endDate: '2026-12-03' } };
const raw = (extra: Record<string, unknown> = {}) => ({ bce097: 'APPLICATION', bzd417: 'SOURCE-CASE', aab004: '原始单位', adc705: '2026-12-01', bbe955: '07', bbe955Name: '办理成功', ...extra });
const logs = [{ bcea9j: 'LOG-1', bzd408Name: '审核', bae045Name: '通过', bee071: '完整未脱敏意见', bcbpjb: '2026-12-03', bae046Name: '原始窗口全名', bab019Name: '测试街道' }];
const client = (rows = [raw()], history = logs) => ({ request: vi.fn(async () => ({ total: rows.length, rows })), requestHandlingRecords: vi.fn(async () => ({ total: history.length, rows: history })) });

describe('HRSS completed handling reuse', () => {
  it('refreshes the list but reuses complete closed-case history, retaining latest fields and full names', async () => {
    const first = await queryHrssLedger(client(), matter, context);
    const load = vi.fn(async () => first.rows[0]), invalidate = vi.fn(), second = client([raw({ aab004: '最新单位' })]);
    const result = await queryHrssLedger(second, matter, { ...context, handlingCache: { load, invalidate } });
    expect(second.request).toHaveBeenCalledTimes(1); expect(second.requestHandlingRecords).not.toHaveBeenCalled();
    expect(result.rows[0]).toMatchObject({ unitName: '最新单位', handlingRecordStatus: 'collected', handlingRecords: [{ operator: '原始窗口全名', opinion: '完整未脱敏意见' }] });
    expect(invalidate).not.toHaveBeenCalled();
  });
  it.each([
    { bbe955: '03', bbe955Name: '待审核' }, { bbe955: '06', bbe955Name: '待支付' },
    { bbe955: '09', bbe955Name: '办理失败（审核不通过）' }, { bzd417: 'CHANGED-JOIN' }, { sphzDate: '2026-12-04' },
  ])('invalidates changed/reopened source evidence before requesting history: %j', async change => {
    const first = await queryHrssLedger(client(), matter, context), invalidate = vi.fn();
    const second = client([raw(change)]); second.requestHandlingRecords.mockRejectedValue(new Error('history unavailable'));
    const result = await queryHrssLedger(second, matter, { ...context, handlingCache: { load: async () => first.rows[0], invalidate } });
    expect(invalidate).toHaveBeenCalledWith(hrssHandlingCacheKey(matter, matter.sources[0], raw(change))); expect(second.requestHandlingRecords).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ total: 0, skippedRecordCount: 1 });
  });
  it('refetches missing, incomplete, old-version and other-account cache entries', async () => {
    const first = await queryHrssLedger(client(), matter, context);
    for (const cached of [null, { ...first.rows[0], handlingRecordStatus: 'failed' }, { ...first.rows[0], handlingRecordCount: 99 }, { ...first.rows[0], handlingCacheVersion: undefined }]) {
      const second = client(); await queryHrssLedger(second, matter, { ...context, handlingCache: { load: async () => cached, invalidate: vi.fn() } });
      expect(second.requestHandlingRecords).toHaveBeenCalledTimes(1);
    }
  });
  it('reuses complete empty terminal history and never caches pending or ambiguous status', async () => {
    const first = await queryHrssLedger(client([raw()], []), matter, context), second = client([raw()], []);
    const result = await queryHrssLedger(second, matter, { ...context, handlingCache: { load: async () => first.rows[0] } });
    expect(result.rows[0]).toMatchObject({ handlingRecordCount: 0, handlingCacheVersion: 1 }); expect(second.requestHandlingRecords).not.toHaveBeenCalled();
    expect(hrssHandlingCacheFingerprint(matter, matter.sources[0], raw({ bbe955: '03', bbe955Name: '待审核' }), {})).toBeUndefined();
    expect(hrssHandlingCacheFingerprint(matter, matter.sources[0], raw({ bbe955: '07', bbe955Name: '待审核' }), {})).toBeUndefined();
  });
  it('accepts source completed-training evidence and explicit recognition decisions, with changed decisions invalidating fingerprints', () => {
    const training = HRSS_MATTER_BY_ID.get('startup-training')!, source = training.sources.find(s => s.id === 'training-completed')!;
    const trainingRaw = { CDB041: 'TRAINING', AAB004: '单位', CCD002: 'APPLY', BJRQ: '2026-12-03' };
    const projected = projectTrainingListRecord(source, trainingRaw);
    expect(hrssHandlingCacheFingerprint(training, source, trainingRaw, projected)).toMatch(/^[a-f0-9]{64}$/);
    expect(hrssHandlingCacheFingerprint(training, training.sources[0], trainingRaw, { ...projected, currentLink: '待审核' })).toBeUndefined();
    const recognition = HRSS_MATTER_BY_ID.get('street-employment-difficulty-recognition')!, recognitionSource = recognition.sources[0];
    const closed = { cde810: 'CASE', cdc137Name: '审核通过', cde808: '2026-12-03' };
    const fingerprint = hrssHandlingCacheFingerprint(recognition, recognitionSource, closed, {});
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(hrssHandlingCacheFingerprint(recognition, recognitionSource, { ...closed, cdc137Name: '待审核' }, {})).toBeUndefined();
    expect(hrssHandlingCacheFingerprint(recognition, recognitionSource, { ...closed, cdc137Name: '审核不通过' }, {})).not.toBe(fingerprint);
  });
  it('invalidates completed-training history when the same case reappears in the progress grid, even if its history fails', async () => {
    const training = HRSS_MATTER_BY_ID.get('startup-training')!;
    const session = { organizationId: '163374', whereKey: 'fixture-key', csrfToken: 'fixture-csrf' };
    let reopened = false;
    const requestTrainingList = vi.fn(async (params: Record<string, unknown>) => {
      if (params.confid === HRSS_TRAINING_HANDLING_CONFIG) {
        if (reopened) throw new Error('history unavailable');
        return { total: 0, rows: [] };
      }
      const progress = String(params.confid).includes('bljdcxjglb');
      return progress === reopened ? { total: 1, rows: [{ CDB041: 'TRAINING', BHEA81: 'BT_SH', AAB004: '单位', CCD002: 'APPLY', BCE089: '2026-12-01', BJRQ: '2026-12-03' }] } : { total: 0, rows: [] };
    });
    const trainingClient = { request: vi.fn(), prepareTrainingSession: vi.fn(async () => session), requestTrainingList };
    const first = await queryHrssLedger(trainingClient, training, context);
    const saved = new Map([[String(first.rows[0].recordKey), first.rows[0]]]);
    const cache = { load: vi.fn(async (key: string) => saved.get(key) ?? null), invalidate: vi.fn(async (key: string) => { saved.delete(key); }) };
    reopened = true;
    const open = await queryHrssLedger(trainingClient, training, { ...context, handlingCache: cache });
    expect(open.skippedRecordCount).toBe(1); expect(cache.invalidate).toHaveBeenCalledWith(first.rows[0].recordKey); expect(saved.size).toBe(0);
    reopened = false; requestTrainingList.mockClear();
    await queryHrssLedger(trainingClient, training, { ...context, handlingCache: cache });
    expect(requestTrainingList.mock.calls.some(([params]) => params.confid === HRSS_TRAINING_HANDLING_CONFIG)).toBe(true);
  });
  it('stops when the trusted reader detects an account/session change', async () => {
    const second = client();
    const error = new AppError('REMOTE_REQUEST_FAILED', 'session switched', { reason: 'QUERY_HANDLING_CACHE_SESSION_CHANGED', retryable: false });
    await expect(queryHrssLedger(second, matter, { ...context, handlingCache: { load: async () => { throw error; } } })).rejects.toBe(error);
    expect(second.requestHandlingRecords).not.toHaveBeenCalled();
  });
  it('uses the stable source history key for cache read, invalidation and commit across A→B reopening→A closing again', async () => {
    const db = new NodeSqliteDriver(':memory:');
    try {
      const store = new HandlingCacheStore(db); await store.initialize();
      const cache = store.bind('guangdong-hrss', matter.id, () => 'a'.repeat(64))!;
      const first = await queryHrssLedger(client([raw({ bce097: 'A' })]), matter, { ...context, handlingCache: cache });
      await db.transaction(async () => { await cache.save(first.rows); });
      const key = String(first.rows[0].handlingCacheKey);
      expect(key).toMatch(/^[a-f0-9]{64}$/); expect(await cache.load(key)).toMatchObject({ handlingRecordStatus: 'collected' });
      // A corrected application number must still find the same source case's complete history.
      const corrected = client([raw({ bce097: 'B' })]);
      const same = await queryHrssLedger(corrected, matter, { ...context, handlingCache: cache });
      expect(same.rows[0].recordKey).not.toBe(first.rows[0].recordKey); expect(same.rows[0].handlingCacheKey).toBe(key);
      expect(corrected.requestHandlingRecords).not.toHaveBeenCalled();
      const reopened = client([raw({ bce097: 'B', bbe955: '03', bbe955Name: '待审核' })]);
      reopened.requestHandlingRecords.mockRejectedValue(new Error('history unavailable'));
      const open = await queryHrssLedger(reopened, matter, { ...context, handlingCache: cache });
      expect(open).toMatchObject({ total: 0, skippedRecordCount: 1 }); expect(await cache.load(key)).toBeNull();
      expect(canonicalHrssSubsidyRows(same.rows, first.rows.map(data => ({ data })))[0].recordKey).toBe(first.rows[0].recordKey);
      const closedAgain = client([raw({ bce097: 'A' })]);
      const final = await queryHrssLedger(closedAgain, matter, { ...context, handlingCache: cache });
      expect(closedAgain.requestHandlingRecords).toHaveBeenCalledTimes(1); expect(final.rows[0].handlingCacheKey).toBe(key);
      await db.transaction(async () => { await cache.save(final.rows); }); expect(await cache.load(key)).toMatchObject({ handlingRecordStatus: 'collected' });
    } finally { await db.close(); }
  });
});
