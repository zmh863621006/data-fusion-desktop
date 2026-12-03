import { AppError } from '../errors/app-error';

/** The source's real bzd417 business id, never a row index or an invented application number. */
export function hrssSubsidyBusinessId(value: unknown): string | undefined {
  const id = typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '';
  return id && id.length <= 256 && !/[\s*＊•●\u0000-\u001f]/.test(id) ? id : undefined;
}

const conflict = () => new AppError('REMOTE_REQUEST_FAILED', '街道办办件的业务编号与已存记录冲突，未保存本次结果', { retryable: false });

/** Run with preview/commit in one transaction. Preserve the first saved key when an application number changes. */
export function canonicalHrssSubsidyRows(
  incoming: Record<string, unknown>[],
  previous: ReadonlyArray<{ data: Record<string, unknown> }>,
): Record<string, unknown>[] {
  const byId = new Map<string, string>(), byKey = new Map<string, string | undefined>();
  for (const { data } of previous) {
    const key = typeof data.recordKey === 'string' ? data.recordKey : undefined;
    if (!key) continue;
    const id = hrssSubsidyBusinessId(data.sourceBusinessId);
    if (byKey.has(key) && byKey.get(key) !== id) throw conflict();
    byKey.set(key, id);
    if (!id) continue;
    if (byId.has(id) && byId.get(id) !== key) throw conflict();
    byId.set(id, key);
  }
  const seenIds = new Set<string>(), seenKeys = new Set<string>();
  return incoming.map(row => {
    const id = hrssSubsidyBusinessId(row.sourceBusinessId);
    const originalKey = typeof row.recordKey === 'string' ? row.recordKey : '';
    if (!originalKey) throw conflict();
    const key = id ? byId.get(id) ?? originalKey : originalKey;
    // Do not silently merge different source cases sharing an application number.
    if (id && ((byKey.get(originalKey) && byKey.get(originalKey) !== id)
      || (byKey.has(originalKey) && originalKey !== key))) throw conflict();
    if ((!id && byKey.get(key)) || (id && seenIds.has(id)) || seenKeys.has(key)) throw conflict();
    if (id) seenIds.add(id);
    seenKeys.add(key);
    return key === originalKey ? row : { ...row, recordKey: key };
  });
}
