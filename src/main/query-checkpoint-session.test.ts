import { afterEach, describe, expect, it, vi } from 'vitest';
import { NodeSqliteDriver } from '../core/storage/database';
import { QueryCheckpointStore } from '../core/query/checkpoints';
import { bindSessionCheckpoint, checkpointSessionHash } from './query-checkpoint-session';

let db: NodeSqliteDriver | undefined;
afterEach(async () => { await db?.close(); db = undefined; vi.restoreAllMocks(); });
const input = { taskId: 'original', systemId: 'guangdong-hrss', matterId: 'unemployment', filters: { startDate: '2026-12-01', endDate: '2026-12-01' } };
async function fixture() {
  db = new NodeSqliteDriver(':memory:');
  const store = new QueryCheckpointStore(db); await store.initialize(); return store;
}

describe('account-bound readonly checkpoints', () => {
  it('uses only the actual matter credential and ignores navigation, observation time and unrelated sessions', () => {
    const hrss = checkpointSessionHash(input.systemId, input.matterId, { accessToken: 'account-a', observedAt: 1, rawCookie: 'wgbt=a' });
    expect(hrss).toBe(checkpointSessionHash(input.systemId, input.matterId, { accessToken: 'account-a', observedAt: 2, rawCookie: 'wgbt=b', trainingCookie: 'training=c' }));
    expect(hrss).not.toBe(checkpointSessionHash(input.systemId, input.matterId, { accessToken: 'account-b' }));
    expect(checkpointSessionHash('guangdong-special-equipment', 'registration', { token: 'account-a', home: '/first' }))
      .toBe(checkpointSessionHash('guangdong-special-equipment', 'registration', { token: 'account-a', home: '/other' }));
    expect(hrss).toMatch(/^[a-f0-9]{64}$/); expect(hrss).not.toContain('account-a');
  });
  it('binds verified monthly ledgers to their own credential family', () => {
    const snapshot = { accessToken: 'access-a', trainingCookie: 'hz_zxzj=training-a', rawCookie: 'wgbt=a' };
    const subsidy = checkpointSessionHash('guangdong-hrss', 'street-startup-employment-subsidy', snapshot);
    expect(subsidy).not.toBeNull();
    expect(subsidy).toBe(checkpointSessionHash('guangdong-hrss', 'street-startup-employment-subsidy', { ...snapshot, trainingCookie: 'different' }));
    const training = checkpointSessionHash('guangdong-hrss', 'startup-training', snapshot);
    expect(training).not.toBeNull(); expect(training).not.toBe(subsidy);
    expect(training).toBe(checkpointSessionHash('guangdong-hrss', 'startup-training', { ...snapshot, accessToken: 'access-b' }));
    expect(training).not.toBe(checkpointSessionHash('guangdong-hrss', 'startup-training', { ...snapshot, trainingCookie: 'training-b' }));
    expect(checkpointSessionHash('guangdong-hrss', 'one-time-job-expansion-subsidy', snapshot)).toBeNull();
  });

  it('continues complete days across irrelevant metadata changes but never across accounts', async () => {
    const store = await fixture();
    let snapshot: Record<string, unknown> = { accessToken: 'private-account-a', observedAt: 1 };
    const first = (await bindSessionCheckpoint(store, { ...input, snapshot: () => snapshot }))!;
    await first.save('2026-12-01', [{ id: 'business-row-a' }]);
    snapshot = { accessToken: 'private-account-a', observedAt: 999, trainingCookie: 'new-independent-session' };
    const continued = (await bindSessionCheckpoint(store, { ...input, taskId: 'retry-a', resumeTaskId: input.taskId, snapshot: () => snapshot }))!;
    expect(await continued.load('2026-12-01')).toEqual([{ id: 'business-row-a' }]);
    snapshot = { accessToken: 'private-account-b' };
    const otherAccount = (await bindSessionCheckpoint(store, { ...input, taskId: 'retry-b', resumeTaskId: input.taskId, snapshot: () => snapshot }))!;
    expect(await otherAccount.load('2026-12-01')).toBeNull();
    expect(JSON.stringify(await db!.all('SELECT * FROM query_checkpoints'))).not.toContain('private-account');
  });

  it.each([null, {}, { metadata: { partition: 'persist:hrss' } }, { rawCookie: 'wgbt=a' }, { accessToken: '' }])(
    'disables checkpoint reuse when the actual business credential is unavailable: %j', async snapshot => {
      const store = await fixture(), open = vi.spyOn(store, 'open');
      expect(await bindSessionCheckpoint(store, { ...input, snapshot: () => snapshot })).toBeUndefined();
      expect(open).not.toHaveBeenCalled();
    });

  it('rejects cached loads, saves and final commit validation after credential change or logout', async () => {
    const store = await fixture(); let credential: string | null = 'account-a';
    const snapshot = () => credential ? { accessToken: credential } : null;
    const first = (await bindSessionCheckpoint(store, { ...input, snapshot }))!;
    await first.save('2026-12-01', [{ id: 'a' }]);
    const retry = (await bindSessionCheckpoint(store, { ...input, taskId: 'retry', resumeTaskId: input.taskId, snapshot }))!;
    credential = 'account-b';
    await expect(retry.load('2026-12-01')).rejects.toMatchObject({ details: { reason: 'QUERY_CHECKPOINT_SESSION_CHANGED' } });
    await expect(retry.save('2026-12-02', [{ id: 'b' }])).rejects.toThrow('会话已切换');
    await expect(retry.assertCurrent()).rejects.toThrow('本次结果尚未保存');
    expect(await db!.all('SELECT * FROM query_checkpoints WHERE task_id=?', ['retry'])).toEqual([]);
    credential = null;
    await expect(first.assertCurrent()).rejects.toThrow('会话已切换');
  });

  it('checks the credential again after an asynchronous cached load, before exposing its rows', async () => {
    const store = await fixture(); let token = 'account-a';
    const open = store.open.bind(store);
    vi.spyOn(store, 'open').mockImplementation(options => {
      const journal = open(options);
      return { ...journal, load: async () => { token = 'account-b'; return [{ id: 'old-account-row' }]; } };
    });
    const checkpoint = (await bindSessionCheckpoint(store, { ...input, resumeTaskId: 'previous', snapshot: () => ({ accessToken: token }) }))!;
    await expect(checkpoint.load('2026-12-01')).rejects.toThrow('会话已切换');
  });

  it('does not inspect credentials for matters without a checkpoint implementation', async () => {
    const store = await fixture(), snapshot = vi.fn(() => ({ accessToken: 'account-a' }));
    expect(await bindSessionCheckpoint(store, { ...input, matterId: 'another-hrss-matter', snapshot })).toBeUndefined();
    expect(snapshot).not.toHaveBeenCalled();
  });
});
