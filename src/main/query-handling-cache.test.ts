import { afterEach, describe, expect, it } from 'vitest';
import { NodeSqliteDriver } from '../core/storage/database';
import { HandlingCacheStore } from './query-handling-cache';
let db: NodeSqliteDriver;
afterEach(async () => { await db?.close(); });
const row = () => ({ recordKey: 'case', handlingCacheVersion: 1, handlingCacheFingerprint: 'evidence', handlingRecordStatus: 'collected',
  handlingRecordCount: 1, handlingRecords: [{ operator: '完整姓名', opinion: '原始意见' }], accessToken: 'never-store', applicant: 'not-cache-data' });
async function setup() { db = new NodeSqliteDriver(':memory:'); const store = new HandlingCacheStore(db); await store.initialize(); return store; }
describe('account-bound terminal handling cache storage', () => {
  it('persists only history fields and reuses them across a new login of the same verified account', async () => {
    const store = await setup(); await store.bind('a', 'one', () => 'a'.repeat(64))!.save([row()]);
    const cached = await store.bind('a', 'one', () => 'a'.repeat(64))!.load('case');
    expect(cached?.handlingRecords).toEqual(row().handlingRecords); expect(cached).not.toHaveProperty('accessToken'); expect(cached).not.toHaveProperty('applicant');
    expect(await store.bind('a', 'one', () => 'b'.repeat(64))!.load('case')).toBeNull();
    expect(await store.bind('a', 'two', () => 'a'.repeat(64))!.load('case')).toBeNull();
    expect(await store.bind('b', 'one', () => 'a'.repeat(64))!.load('case')).toBeNull();
  });
  it('refuses unknown identities and stops both reads and writes after account switching', async () => {
    const store = await setup(); expect(store.bind('a', 'one', () => null)).toBeUndefined();
    let scope: string | null = 'a'.repeat(64); const bound = store.bind('a', 'one', () => scope)!;
    scope = 'b'.repeat(64);
    await expect(bound.load('case')).rejects.toMatchObject({ details: { reason: 'QUERY_HANDLING_CACHE_SESSION_CHANGED' } });
    await expect(bound.save([row()])).rejects.toThrow('会话已切换');
    await expect(bound.invalidate!('case')).rejects.toThrow('会话已切换');
    expect(await db.get('SELECT COUNT(*) n FROM query_handling_cache')).toEqual({ n: 0 });
  });
  it('invalidates a reopened or incomplete case, accepts complete empty histories, and participates in atomic commits', async () => {
    const store = await setup(), bound = store.bind('a', 'one', () => 'a'.repeat(64))!;
    await bound.save([row()]); await bound.save([{ ...row(), handlingRecordStatus: 'failed' }]); expect(await bound.load('case')).toBeNull();
    await bound.save([{ ...row(), handlingRecords: [], handlingRecordCount: 0 }]); expect((await bound.load('case'))?.handlingRecords).toEqual([]);
    await bound.invalidate!('case');
    await expect(db.transaction(async () => { await bound.save([row()]); throw Error('commit failure'); })).rejects.toThrow('commit failure');
    expect(await bound.load('case')).toBeNull();
  });
});
