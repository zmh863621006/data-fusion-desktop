import { describe, expect, it } from 'vitest';
import { resolveOneWindowDateFilters, oneWindowDateRangeLabel } from './date-range';
import { parseOneWindowSchedule } from './scheduler';
const filters = { dateType: 'received' as const, startDate: '2026-11-01', endDate: '2026-11-30', state: '4' };
const now = Date.parse('2026-12-31T16:01:00Z'); // Beijing January 1.
describe('one-window rolling calendar ranges', () => {
  it('retains fixed snapshots and resolves today, yesterday and inclusive recent days in Beijing', () => {
    expect(resolveOneWindowDateFilters(filters, parseOneWindowSchedule({}), now)).toEqual(filters);
    for (const [rangeMode, startDate, endDate] of [
      ['today','2027-01-01','2027-01-01'], ['yesterday','2026-12-31','2026-12-31'], ['recent-days','2026-12-26','2027-01-01'],
    ]) expect(resolveOneWindowDateFilters(filters,parseOneWindowSchedule({rangeMode,rangeDays:7}),now)).toEqual({ ...filters,startDate,endDate });
    expect(oneWindowDateRangeLabel(filters)).toBe('2026-11-01 至 2026-11-30');
  });
  it('overlaps the last complete day and uses an explicit initial day or today before the first success', () => {
    const schedule = parseOneWindowSchedule({rangeMode:'since-success'});
    expect(resolveOneWindowDateFilters(filters,schedule,now,'2026-12-30').startDate).toBe('2026-12-30');
    expect(resolveOneWindowDateFilters(filters,schedule,now).startDate).toBe('2026-11-01');
    expect(resolveOneWindowDateFilters({...filters,startDate:''},schedule,now).startDate).toBe('2027-01-01');
    expect(resolveOneWindowDateFilters(filters,schedule,now,'2027-01-03').startDate).toBe('2027-01-01');
  });
  it('rejects ambiguous all-date rolling filters and invalid ranges instead of broadening a query', () => {
    expect(()=>resolveOneWindowDateFilters({...filters,dateType:'all'},parseOneWindowSchedule({rangeMode:'today'}),now)).toThrow('滚动日期');
    for(const value of [{rangeMode:'unknown'},{rangeDays:0},{rangeDays:1.5},{rangeDays:367}]) expect(()=>parseOneWindowSchedule(value)).toThrow();
    expect(()=>resolveOneWindowDateFilters(filters,parseOneWindowSchedule({}),NaN)).toThrow('时间无效');
  });
});
