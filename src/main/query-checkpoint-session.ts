import { createHash } from 'node:crypto';
import { AppError } from '../core/errors/app-error';
import type { QueryCheckpointStore } from '../core/query/checkpoints';
import type { QueryCheckpoint } from '../core/query/types';
import { HRSS_MATTER_BY_ID } from '../plugins/guangdong-hrss/catalog';

const credentialField = (systemId: string, matterId: string) => systemId === 'guangdong-special-equipment' ? 'token'
  : systemId !== 'guangdong-hrss' ? null
  : matterId === 'startup-training' ? 'trainingCookie'
  : HRSS_MATTER_BY_ID.get(matterId)?.sources.some(source => source.pagination !== 'wgbt') ? 'accessToken' : null;

/** Only the credential actually sent by this matter identifies its read scope. */
export function checkpointSessionHash(systemId: string, matterId: string, snapshot: unknown): string | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const field = credentialField(systemId, matterId);
  if (!field) return null;
  const credential = (snapshot as Record<string, unknown>)[field];
  if (typeof credential !== 'string' || !credential.trim() || credential.length > 65_536 || /[\r\n]/.test(credential)) return null;
  return createHash('sha256').update(JSON.stringify(['query-checkpoint-credential-v1', systemId, field, credential])).digest('hex');
}

export interface SessionBoundCheckpoint extends QueryCheckpoint {
  assertCurrent(): Promise<void>;
  clear(): Promise<void>;
}

/** Never reuse rows after an account/token switch, even when every day was cached. */
export async function bindSessionCheckpoint(store: QueryCheckpointStore, input: {
  taskId: string; resumeTaskId?: string; systemId: string; matterId: string; filters: Record<string, unknown>;
  snapshot(): unknown | Promise<unknown>;
}): Promise<SessionBoundCheckpoint | undefined> {
  if (!credentialField(input.systemId, input.matterId)) return undefined;
  const currentHash = async () => checkpointSessionHash(input.systemId, input.matterId, await input.snapshot());
  const session = await currentHash();
  // A partition name or generic authenticated state does not establish an account identity.
  if (!session) return undefined;
  const journal = store.open({ ...input, session });
  const assertCurrent = async () => {
    if (await currentHash() !== session) throw new AppError('REMOTE_REQUEST_FAILED',
      '业务系统账号或登录会话已切换，请重新回流；本次结果尚未保存', { reason: 'QUERY_CHECKPOINT_SESSION_CHANGED', retryable: false });
  };
  return {
    assertCurrent, clear: () => journal.clear(),
    load: async day => {
      await assertCurrent();
      const rows = await journal.load(day);
      await assertCurrent();
      return rows;
    },
    save: async (day, rows) => {
      await assertCurrent();
      await journal.save(day, rows);
      await assertCurrent();
    },
  };
}
