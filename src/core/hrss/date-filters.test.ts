import { describe, expect, it } from 'vitest';
import { hrssDateBasis, hrssDateFilter, hrssDefaultDateFilters, hrssReturnDateDetails, hrssTaskDateLabel, validateHrssDateFilters } from './date-filters';

describe('requested dates and effective HRSS query scope', () => {
  it('defaults unemployment and other controls to the Shanghai calendar month across a UTC month boundary', () => {
    const now = Date.parse('2026-10-31T23:30:00Z');
    expect(hrssDefaultDateFilters('unemployment', now)).toEqual({ startDate: '2026-11-01', endDate: '2026-11-01' });
    expect(hrssDefaultDateFilters('job-seeking-startup-subsidy', now)).toEqual({ startDate: '2026-11-01', endDate: '2026-11-01' });
  });
  it('uses the first of this month through today for an ordinary mid-month launch',()=>{
    const now=Date.parse('2026-11-25T09:00:00Z');
    expect(hrssDefaultDateFilters('unemployment',now)).toEqual({startDate:'2026-11-01',endDate:'2026-11-25'});
    expect(hrssDefaultDateFilters('startup-training',now)).toEqual(hrssDefaultDateFilters('unemployment',now));
  });
  it('keeps the poverty date selection separate from its authorized original-list query scope', () => {
    const filters = { startDate: '2026-10-01', endDate: '2026-10-31' };
    const details = hrssReturnDateDetails('poverty-alleviation-personnel', filters);
    expect(details).toEqual({ requestedStartDate: filters.startDate, requestedEndDate: filters.endDate, dateFilterStatus: 'pending', dateScope: 'original-list-no-date' });
    expect(details).not.toHaveProperty('startDate'); expect(details).not.toHaveProperty('endDate');
    expect(hrssTaskDateLabel(details)).toBe('按原列表条件回流（未按日期筛选）');
    expect(hrssDateFilter('poverty-alleviation-personnel')).toEqual({mode:'pending',message:''});
  });
  it.each([
    ['unemployment','bce089','登记日期'],['job-seeking-startup-subsidy','adc705','申请日期'],
    ['employment-difficulty-recognition','cdc138','申请日期'],['youth-internship-unit','cdc111','申请日期'],
    ['unemployment-tracking-service','bae003','服务对象创建日期'],['startup-training','BCE089','申请日期'],
    ['enterprise-hiring-difficult-personnel-subsidy','adc705','申请日期'],
  ])('keeps source-specific effective dates for %s', (matterId,field,label) => {
    const filters = { startDate: '2026-10-01', endDate: '2026-10-31' };
    expect(hrssReturnDateDetails(matterId, filters)).toMatchObject({ ...filters, dateFilterStatus: 'applied', dateBasis: field, dateBasisLabel:label });
    expect(hrssTaskDateLabel(hrssReturnDateDetails(matterId, filters))).toBe('2026-10-01 至 2026-10-31');
    expect(hrssDateFilter(matterId).message).toContain(label);
  });
  it('does not label the internship personnel date as an application date',()=>{
    expect(hrssDateBasis('youth-internship-agreement')).toEqual({field:'review:cdc111;registration:bae062',label:'审核申请日期／查询见习开始日期'});
    expect(hrssDateFilter('youth-internship-agreement').message).toContain('查询列表按见习开始日期');
    expect(hrssDateFilter('one-time-job-expansion-subsidy').mode).toBe('pending');
  });
  it('records selected street dates without borrowing verified dates from the human-resources list',()=>{
    const filters={startDate:'2026-12-01',endDate:'2026-12-03'};
    for(const id of ['street-youth-internship-agreement','street-poverty-alleviation-personnel']) {
      expect(hrssDateBasis(id)).toBeUndefined();
      expect(hrssDateFilter(id).mode).toBe('pending');
      const details=hrssReturnDateDetails(id,filters);
      expect(details).toEqual({requestedStartDate:filters.startDate,requestedEndDate:filters.endDate,dateFilterStatus:'pending',dateScope:'blocked-unverified-handling'});
      expect(hrssTaskDateLabel(details)).toBe('所选 2026-12-01 至 2026-12-03（办理记录查询尚待核对）');
    }
    expect(hrssDateBasis('unemployment')?.label).toBe('登记日期');
  });
  it.each(['self-employment-identity','job-seeking-startup-subsidy','graduate-flexible-employment-subsidy',
    'difficult-flexible-employment-subsidy','one-time-startup-subsidy','startup-rent-subsidy',
    'startup-employment-subsidy','employment-internship-subsidy','greater-bay-youth-living-subsidy'])
  ('uses the verified street %s application dates and keeps its human list mode unchanged',baseId=>{
    const id='street-'+baseId,filters={startDate:'2026-12-01',endDate:'2026-12-03'};
    expect(hrssDateBasis(id)).toEqual({field:'adc705',label:'申请日期'});
    expect(hrssDateFilter(id)).toEqual({mode:'applied',message:'按所选申请日期查询原系统列表。保留待受理办件；其他办件继续提取全部办理记录。'});
    expect(hrssReturnDateDetails(id,filters)).toMatchObject({...filters,dateFilterStatus:'applied',dateBasis:'adc705'});
    expect(hrssDateFilter(baseId)).toEqual({mode:'applied',message:'按所选申请日期查询原系统列表。'});
  });
  it.each([
    { startDate: '2026-02-30', endDate: '2026-03-01' }, { startDate: '2026-11-05', endDate: '2026-11-01' },
    { startDate: '', endDate: '2026-11-05' }, { startDate: '2026-11-01' },
  ])('rejects invalid selected date ranges before any remote query: %j', filters => {
    expect(() => validateHrssDateFilters(filters)).toThrow();
  });
});
