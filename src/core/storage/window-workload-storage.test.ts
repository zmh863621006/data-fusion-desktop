import { afterEach, beforeEach, expect, it } from 'vitest';
import { NodeSqliteDriver } from './database';
import { SqliteLocalRepository } from './sqlite-repository';
import { SqlitePlatformStore } from './platform-store';
import { SHENZHEN_SYSTEM_ID, shenzhenRecordMatterId } from '../../plugins/shenzhen-integrated-services/catalog';
let database: NodeSqliteDriver, store: SqlitePlatformStore;
const systemId = 'guangdong-hrss', street = 'startup-training';
beforeEach(async () => { database = new NodeSqliteDriver(':memory:'); await new SqliteLocalRepository(database).initialize(); store = new SqlitePlatformStore(database); await store.initialize(); });
afterEach(async () => { await database.close(); });
async function insert(system: string, matter: string, key: string) {
  await database.run('INSERT INTO local_records(system_id,matter_id,record_key,data_json,first_seen_at,updated_at) VALUES(?,?,?,?,?,?)', [system, matter, key, JSON.stringify({ applyBh: key }), 1, 1]);
}
it('reads the merged authorized ledger instead of only the last successful query range', async () => {
  await insert(systemId, street, 'old-month-case'); await insert(systemId, street, 'new-month-case');
  await insert(systemId, 'unemployment', 'human-only');
  await store.save({ id: 'latest-small-batch', systemId, matterId: street, type: 'data-return', name: 'test', status: 'completed',
    progress: { current: 1, total: 1 }, createdAt: 1, finishedAt: 2, details: { startDate: '2026-12-01', endDate: '2026-12-01' } });
  await store.replaceTaskOutput('latest-small-batch', systemId, street, [{ recordKey: 'new-month-case', data: {} }]);
  const data = await store.windowWorkloadSnapshot([{ systemId, matterId: street, recordMatterId: street }]);
  expect(data.records).toHaveLength(2);
  expect(data.records.map(row => row.recordKey)).toEqual(['old-month-case', 'new-month-case']);
  expect(data.coverage[0]).toMatchObject({ hasData: true, lastSuccessAt: 2, queryRange: { startDate: '2026-12-01', endDate: '2026-12-01' } });
});
it('reads shared Shenzhen storage once while retaining separately authorized menu scopes', async () => {
  const post = 'poverty-alleviation-post-subsidy', social = 'poverty-alleviation-social-insurance-subsidy';
  const recordMatterId = shenzhenRecordMatterId(SHENZHEN_SYSTEM_ID, post);
  await insert(SHENZHEN_SYSTEM_ID, recordMatterId, 'one-case');
  const data = await store.windowWorkloadSnapshot([post, social].map(matterId => ({ systemId: SHENZHEN_SYSTEM_ID, matterId, recordMatterId })));
  expect(data.records).toHaveLength(1); expect(data.coverage).toHaveLength(2);
  expect(data.coverage.every(item => item.hasData)).toBe(true);
});
it('distinguishes a successfully empty batch from an unsampled matter without inserting records', async () => {
  await store.save({ id: 'empty-batch', systemId, matterId: street, type: 'data-return', name: 'test', status: 'completed', progress: { current: 0 }, createdAt: 1, finishedAt: 2 });
  const data = await store.windowWorkloadSnapshot([street, 'street-poverty-alleviation-personnel'].map(matterId => ({ systemId, matterId, recordMatterId: matterId })));
  expect(data.records).toEqual([]);
  expect(data.coverage.map(item => item.hasData)).toEqual([true, false]);
  expect(await database.get<{ count: number }>('SELECT count(*) count FROM local_records')).toEqual({ count: 0 });
});
it('retains historical successful periods and marks old completed-with-skips tasks as partial', async () => {
  for (const [id, startDate, endDate, progress] of [
    ['january', '2026-01-01', '2026-01-31', { current: 1 }],
    ['march', '2026-03-01', '2026-03-31', { current: 1, skippedRequests: 1 }],
    ['april', '2026-04-01', '2026-04-30', { current: 1, skippedRecords: 1 }],
  ] as const) await store.save({ id, systemId, matterId: street, type: 'data-return', name: id, status: 'completed', progress,
    createdAt: 1, finishedAt: 2, details: { startDate, endDate, dateBasis: '申请日期' } });
  const result = await store.windowWorkloadSnapshot([{ systemId, matterId: street, recordMatterId: street }]);
  expect(result.coverage[0].collectionRanges).toEqual([
    { startDate: '2026-01-01', endDate: '2026-01-31', dateBasis: '申请日期' },
    { startDate: '2026-03-01', endDate: '2026-04-30', dateBasis: '申请日期', partial: true },
  ]);
});
it('prefers durable precise progress ranges over requested dates and legacy details', async () => {
  await store.save({ id: 'precise', systemId, matterId: street, type: 'data-return', name: 'precise', status: 'completed',
    progress: { current: 2, partial: true, skippedRequests: 1, collectionRanges: [
      { startDate: '2026-05-01', endDate: '2026-05-03' },
      { startDate: '2026-05-04', endDate: '2026-05-04', partial: true },
      { startDate: '2026-05-06', endDate: '2026-05-07' },
    ] }, createdAt: 1, finishedAt: 2,
    details: { startDate: '2026-01-01', endDate: '2026-12-31', dateBasis: '申请日期', collectionRanges: [{ startDate: '2026-01-01', endDate: '2026-02-28' }] } });
  const result = await store.windowWorkloadSnapshot([{ systemId, matterId: street, recordMatterId: street }]);
  expect(result.coverage[0].collectionRanges).toEqual([
    { startDate: '2026-05-01', endDate: '2026-05-03', dateBasis: '申请日期' },
    { startDate: '2026-05-04', endDate: '2026-05-04', dateBasis: '申请日期', partial: true },
    { startDate: '2026-05-06', endDate: '2026-05-07', dateBasis: '申请日期' },
  ]);
});
it('does not treat completed partial zero batches as confirmed empty personnel snapshots', async () => {
  await store.save({ id: 'complete', systemId, matterId: street, type: 'data-return', name: 'complete', status: 'completed', progress: { current: 1 }, createdAt: 1, finishedAt: 2 });
  await store.replaceTaskOutput('complete', systemId, street, [{ recordKey: 'complete-row', data: { name: '测试人员' } }]);
  await store.save({ id: 'new-partial', systemId, matterId: street, type: 'data-return', name: 'partial', status: 'completed',
    progress: { current: 0, partial: true, skippedRecords: 1 }, createdAt: 3, finishedAt: 4 });
  const result = await store.successfulSnapshots(systemId, [street]);
  expect(result.records.map(row => row.recordKey)).toEqual(['complete-row']);
  expect(result.tasks.map(task => task.id)).toEqual(['new-partial', 'complete']);
});
