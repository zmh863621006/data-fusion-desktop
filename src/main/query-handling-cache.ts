import { AppError } from '../core/errors/app-error';
import type { DatabaseDriver } from '../core/storage/database';
import type { QueryHandlingCache } from '../core/query/types';

export class HandlingCacheStore {
  constructor(private readonly database: DatabaseDriver) {}
  async initialize() {
    await this.database.exec(`CREATE TABLE IF NOT EXISTS query_handling_cache(
      system_id TEXT NOT NULL,matter_id TEXT NOT NULL,account_scope TEXT NOT NULL,record_key TEXT NOT NULL,
      data_json TEXT NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(system_id,matter_id,account_scope,record_key));`);
  }
  bind(systemId: string, matterId: string, currentScope: () => string | null): (QueryHandlingCache & {
    assertCurrent(): void; save(rows: readonly Record<string, unknown>[]): Promise<void>;
  }) | undefined {
    const scope = currentScope();
    if (!scope || !/^[a-f0-9]{64}$/.test(scope)) return undefined;
    const assertCurrent = () => {
      if (currentScope() !== scope) throw new AppError('REMOTE_REQUEST_FAILED', '业务系统账号或登录会话已切换，请重新回流',
        { reason: 'QUERY_HANDLING_CACHE_SESSION_CHANGED', retryable: false });
    };
    const params = (key: string) => [systemId, matterId, scope, key];
    const invalidate = async (key: string) => { assertCurrent(); await this.database.run('DELETE FROM query_handling_cache WHERE system_id=? AND matter_id=? AND account_scope=? AND record_key=?', params(key)); assertCurrent(); };
    return {
      assertCurrent, invalidate,
      load: async key => {
        assertCurrent();
        const row = await this.database.get<{ data_json: string }>('SELECT data_json FROM query_handling_cache WHERE system_id=? AND matter_id=? AND account_scope=? AND record_key=?', params(key));
        assertCurrent();
        if (!row) return null;
        try { const value = JSON.parse(row.data_json); return value && typeof value === 'object' && !Array.isArray(value) ? value : null; } catch { return null; }
      },
      save: async rows => {
        assertCurrent();
        for (const row of rows) {
          const key = row.handlingCacheKey ?? row.recordKey;
          if (typeof key !== 'string') continue;
          if (row.handlingCacheVersion !== 1 || typeof row.handlingCacheFingerprint !== 'string'
            || row.handlingRecordStatus !== 'collected' || !Array.isArray(row.handlingRecords)
            || row.handlingRecordCount !== row.handlingRecords.length) { await invalidate(key); continue; }
          const data = Object.fromEntries(['handlingCacheVersion', 'handlingCacheFingerprint', 'handlingRecordStatus', 'handlingRecordCount', 'handlingRecords'].map(key => [key, row[key]]));
          await this.database.run(`INSERT INTO query_handling_cache VALUES(?,?,?,?,?,?)
            ON CONFLICT(system_id,matter_id,account_scope,record_key) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at`,
          [...params(key), JSON.stringify(data), Date.now()]);
          assertCurrent();
        }
      },
    };
  }
}
