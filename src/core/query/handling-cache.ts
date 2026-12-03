import { createHash } from 'node:crypto';
import { AppError } from '../errors/app-error';

export interface HandlingCacheReader {
  /** Main-process reader bound to the validated account, system and storage matter. */
  load(recordKey: string): Promise<Record<string, unknown> | null>;
  /** Forget a formerly complete case after observing reopening, changed state or invalid data. */
  invalidate?(recordKey: string): Promise<void>;
}
const cancelled = (signal?: AbortSignal) => { if (signal?.aborted) throw new AppError('TASK_CANCELLED', '回流任务已取消'); };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const fields = ['operator', 'organization', 'handledAt', 'step', 'action', 'result', 'opinion'] as const;

/** Only explicit source completion evidence may produce a fingerprint. Callers must not infer it from history size. */
export function handlingCacheFingerprint(source: string, evidence: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(['handling-cache', 1, source, evidence])).digest('hex');
}
function complete(row: Record<string, unknown>): boolean {
  return row.handlingRecordStatus === 'collected' && Number.isSafeInteger(row.handlingRecordCount)
    && Array.isArray(row.handlingRecords) && row.handlingRecordCount === row.handlingRecords.length
    && row.handlingRecords.length <= 10_000
    && row.handlingRecords.every(item => object(item) && fields.every(field => typeof item[field] === 'string'));
}
function reuse(current: Record<string, unknown>, cached: Record<string, unknown> | null | undefined, fingerprint: string): Record<string, unknown> | null {
  if (!cached || cached.handlingCacheVersion !== 1 || cached.handlingCacheFingerprint !== fingerprint || !complete(cached)) return null;
  // Keep the freshly queried list fields and preserve full original process names and opinions.
  return { ...current, handlingRecords: structuredClone(cached.handlingRecords), handlingRecordCount: cached.handlingRecordCount,
    handlingRecordStatus: 'collected', handlingCacheVersion: 1, handlingCacheFingerprint: fingerprint };
}

export async function readCachedHandling(current: Record<string, unknown>, fingerprint: string | undefined,
  cache?: HandlingCacheReader, signal?: AbortSignal, previous?: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  cancelled(signal);
  const key = String(current.handlingCacheKey ?? current.recordKey);
  if (!fingerprint) {
    await cache?.invalidate?.(key); cancelled(signal); return null;
  }
  const inQuery = reuse(current, previous, fingerprint);
  if (inQuery) return inQuery;
  const cached = await cache?.load(key); cancelled(signal);
  const result = reuse(current, cached, fingerprint);
  if (result) return result;
  if (cached) { await cache?.invalidate?.(key); cancelled(signal); }
  return null;
}

/** Failed, skipped-pending and malformed snapshots never become reusable history. */
export function markHandlingCache(row: Record<string, unknown>, fingerprint: string | undefined): void {
  if (fingerprint && complete(row)) {
    row.handlingCacheVersion = 1; row.handlingCacheFingerprint = fingerprint;
  } else {
    delete row.handlingCacheVersion; delete row.handlingCacheFingerprint;
  }
}
