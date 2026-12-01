import { readFile, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export function backupStatePath(dataPath) { return dataPath === ':memory:' ? null : join(dirname(dataPath), 'operations', 'backup-status.json'); }
/** Read-only dependency snapshot, intended only for the authenticated management surface. */
export async function operationsSnapshot({ database, dataPath, ossConfigured = false, backupStatusPath = backupStatePath(dataPath), disk = statfs, now = Date.now() }) {
  let dbStatus = 'error', diskStatus = 'unknown', availableBytes = null, totalBytes = null;
  try { if (database.prepare('PRAGMA quick_check(1)').get().quick_check === 'ok') dbStatus = 'ok'; } catch {}
  if (dataPath !== ':memory:') try {
    const value = await disk(dirname(dataPath));
    availableBytes = Number(value.bavail) * Number(value.bsize); totalBytes = Number(value.blocks) * Number(value.bsize);
    if (!Number.isSafeInteger(availableBytes) || !Number.isSafeInteger(totalBytes)) throw Error('invalid disk statistics');
    diskStatus = availableBytes < Math.max(512*1024*1024, totalBytes*.05) ? 'low' : 'ok';
  } catch { availableBytes = null; totalBytes = null; }
  let backup = { status: 'missing', lastSuccessAt: null, lastAttemptAt: null, code: null, stale: true };
  if (backupStatusPath) try {
    if ((await stat(backupStatusPath)).size > 16*1024) throw Error('size');
    const value = JSON.parse(await readFile(backupStatusPath, 'utf8'));
    const success = Number.isSafeInteger(value.lastSuccessAt) && value.lastSuccessAt > 0 && value.lastSuccessAt <= now ? value.lastSuccessAt : null;
    backup = { status: ['ok','error','running'].includes(value.status) ? value.status : 'error', lastSuccessAt: success,
      lastAttemptAt: Number.isSafeInteger(value.lastAttemptAt) ? value.lastAttemptAt : null,
      code: ['BACKUP_FAILED','BACKUP_BUSY','BACKUP_SOURCE_MISSING','BACKUP_VERIFY_FAILED','BACKUP_CONFIG_MISSING'].includes(value.code) ? value.code : null,
      scope: ['database-only','database-config-artifacts'].includes(value.scope) ? value.scope : undefined,
      stale: !success || now-success > 36*3600_000 };
    if (backup.status === 'running' && backup.lastAttemptAt && now-backup.lastAttemptAt > 6*3600_000) backup = {...backup,status:'error',code:'BACKUP_STALLED'};
  } catch (error) { if (error.code !== 'ENOENT') backup = { ...backup, status:'error', code:'BACKUP_VERIFY_FAILED' }; }
  return { checkedAt: now, database: { status: dbStatus }, disk: { status: diskStatus, availableBytes, totalBytes },
    oss: { configured: Boolean(ossConfigured), verified: false }, backup,
    status: dbStatus !== 'ok' || diskStatus === 'low' || backup.status === 'error' ? 'attention' : backup.stale || diskStatus === 'unknown' ? 'warning' : 'ok' };
}
