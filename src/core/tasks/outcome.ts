import type { RuntimeTask, TaskProgress } from './engine';

/** Progress is persisted; task.result intentionally is not available after restarting. */
export function progressHasGaps(progress: Pick<TaskProgress, 'partial' | 'skippedRequests' | 'skippedRecords' | 'collectionRanges'>): boolean {
  return progress.partial === true || (progress.skippedRequests ?? 0) > 0 || (progress.skippedRecords ?? 0) > 0
    || Boolean(progress.collectionRanges?.some(range => range.partial));
}

export const taskHasGaps = (task: Pick<RuntimeTask, 'status' | 'progress'>): boolean => task.status === 'completed' && progressHasGaps(task.progress);
