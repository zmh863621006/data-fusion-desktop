import { handlingCacheFingerprint } from '../../core/query/handling-cache';

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const terminalSteps = new Set(['办结', '已办结', '结束', '已结束', '归档', '已归档']);

/** bjsj is the source's completion date; a visible active/reopened step overrides a stale date. */
export function shenzhenHandlingCacheFingerprint(raw: Record<string, unknown>, row: Record<string, unknown>): string | undefined {
  if (!text(row.finishedAt)) return;
  const step = text(row.currentStep), state = text(row.businessState);
  if (/待|未办结|未完成|办理中|处理中|重新|重开|退回|撤回/.test(step + state)) return;
  if (step && !terminalSteps.has(step)) return;
  return handlingCacheFingerprint('shenzhen-integrated-services', [row.sourceMatterId, row.applicationNumber, row.processNumber,
    row.scenarioId, row.subjectNumber, state, step, text(raw.dqhj), row.currentAssignee, row.finishedAt]);
}
