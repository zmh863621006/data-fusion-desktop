import type { OneWindowFilters } from './types';
import { parseOneWindowSchedule, type OneWindowSchedule } from './scheduler';

const DAY = 86_400_000;
const OFFSET = 8 * 3_600_000;
const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day)
  && Number.isFinite(Date.parse(day + 'T00:00:00Z')) && new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) === day;

/** Resolve Beijing calendar days independently of the workstation timezone. */
export function resolveOneWindowDateFilters(filters: OneWindowFilters, schedule: OneWindowSchedule,
  now: number, lastSuccessDate?: string | null): OneWindowFilters {
  const normalized = parseOneWindowSchedule(schedule);
  if (!Number.isSafeInteger(now) || now <= 0 || now > 8.64e15 - OFFSET) throw new Error('回流执行时间无效');
  if (normalized.rangeMode === 'fixed') return { ...filters };
  if (!['received', 'finished'].includes(filters.dateType)) throw new Error('滚动日期范围需选择接收／受理日期或办结日期');
  const today = new Date(now + OFFSET).toISOString().slice(0, 10);
  const shift = (day: string, count: number) => new Date(Date.parse(day + 'T00:00:00Z') + count * DAY).toISOString().slice(0, 10);
  let start = today, end = today;
  if (normalized.rangeMode === 'yesterday') start = end = shift(today, -1);
  if (normalized.rangeMode === 'recent-days') start = shift(today, 1 - normalized.rangeDays!);
  if (normalized.rangeMode === 'since-success') {
    // Include the last completed day again so midnight boundaries cannot leave a gap.
    start = lastSuccessDate && validDay(lastSuccessDate) ? lastSuccessDate
      : validDay(filters.startDate) ? filters.startDate : today;
    if (start > today) start = today;
  }
  return { ...filters, startDate: start, endDate: end };
}

export function oneWindowDateRangeLabel(filters: OneWindowFilters): string {
  return filters.dateType === 'all' ? '全部日期'
    : filters.startDate && filters.endDate ? `${filters.startDate} 至 ${filters.endDate}` : '请选择完整的日期范围';
}
