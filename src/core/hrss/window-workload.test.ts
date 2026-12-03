import { describe, expect, it } from 'vitest';
import { buildWindowWorkload, defaultWindowWorkloadFilters, mergeWindowCollectionRanges, normalizeWindowWorkloadFilters,
  type WindowWorkloadInput, type WindowWorkloadRecord, type WindowWorkloadScope } from './window-workload';
import { SHENZHEN_INSURANCE_MATTER, SHENZHEN_POST_MATTER, SHENZHEN_SYSTEM_ID } from '../../plugins/shenzhen-integrated-services/catalog';

const HRSS = 'guangdong-hrss', STREET = 'enterprise-hiring-difficult-personnel-subsidy';
const NOW = Date.parse('2026-12-03T04:00:00Z');
const filters = { startDate: '2026-12-01', endDate: '2026-12-03' };
const scope = (systemId = HRSS, matterId = STREET, values: Partial<WindowWorkloadScope> = {}): WindowWorkloadScope => ({
  systemId, matterId, matterName: matterId === STREET ? '企业招用困难人员补贴' : '社保及岗位补贴', hasData: true, lastSuccessAt: NOW - 1000, ...values,
});
const event = (values: Record<string, unknown> = {}) => ({ operator: '窗口甲', organization: '测试街道', handledAt: '2026-12-02 09:00:00',
  step: '受理', action: '受理通过', result: '通过', opinion: '符合条件', ...values });
const row = (values: Record<string, unknown> = {}, options: Partial<WindowWorkloadRecord> = {}): WindowWorkloadRecord => ({
  systemId: HRSS, matterId: STREET, recordKey: 'case-one', updatedAt: NOW, data: {
    applyBh: 'CASE-ONE', applyDate: '2026-10-01', unitName: '测试单位', handlingRecordStatus: 'collected', handlingRecords: [event()], ...values,
  }, ...options,
});
const build = (values: Partial<WindowWorkloadInput> = {}) => buildWindowWorkload({ records: [], scopes: [scope()], filters, now: NOW, ...values });

describe('window workload filters and access boundary', () => {
  it('defaults to the Chinese current month independently from the host timezone', () => {
    const now = Date.parse('2026-11-30T17:00:00Z');
    expect(defaultWindowWorkloadFilters(now)).toEqual({ startDate: '2026-12-01', endDate: '2026-12-01' });
    expect(normalizeWindowWorkloadFilters(undefined, now)).toEqual(defaultWindowWorkloadFilters(now));
  });
  it.each([null, [], { startDate: '2026-02-30', endDate: '2026-03-01' }, { startDate: '2026-12-03', endDate: '2026-12-01' },
    { startDate: '2026-01-01' }, { startDate: '2000-01-01', endDate: '2026-12-01' }, { systemId: 'untrusted' },
    { organization: { token: 'secret' } }, { personKey: 'x'.repeat(257) }, { organization: 'bad\nname' },
    JSON.parse('{"__proto__":{"polluted":true}}'), { unknown: 'value' },
  ])('rejects malformed or over-broad filters %j', input => {
    expect(() => normalizeWindowWorkloadFilters(input, NOW)).toThrow();
  });
  it('filters records and options strictly to allowed street or Shenzhen scopes', () => {
    const result = build({ scopes: [scope(), scope(HRSS, 'unemployment'), scope('untrusted', STREET)], records: [row(),
      row({ handlingRecords: [event({ operator: 'UNAUTHORIZED' })] }, { matterId: 'unemployment' }),
      row({ handlingRecords: [event({ operator: 'SECRET' })] }, { matterId: 'retired-military-employment-subsidy' }),
      row({}, { systemId: 'untrusted' })] });
    expect(result.summary).toMatchObject({ authorizedMatterCount: 1, caseCount: 1, eventCount: 1 });
    expect(JSON.stringify(result)).not.toMatch(/UNAUTHORIZED|SECRET|untrusted/);
    expect(result.options.matters).toHaveLength(1);
  });
  it('excludes unemployment and all three tracking services from street statistics even with stale scope input',()=>{
    const removed=['street-unemployment','street-graduate-tracking-service','street-difficult-tracking-service','street-unemployment-tracking-service'];
    const result=build({scopes:[scope(),...removed.map(id=>scope(HRSS,id))],records:[row(),...removed.map(id=>row({handlingRecords:[event({operator:'不应出现的人员'})]},{matterId:id}))]});
    expect(result.summary).toMatchObject({authorizedMatterCount:1,caseCount:1,eventCount:1});
    expect(result.options.matters).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('不应出现的人员');
  });
  it('distinguishes never collected, a known empty batch and a local-only ledger', () => {
    expect(build({ scopes: [scope(HRSS, STREET, { hasData: false, lastSuccessAt: null, queryAvailable: false })] }))
      .toMatchObject({ summary: { caseCount: null, eventCount: null }, coverage: { state: 'not-synced', unavailableMatterCount: 1 }, daily: [] });
    expect(build()).toMatchObject({ summary: { caseCount: 0, eventCount: 0 }, coverage: { state: 'synced' } });
    expect(build({ scopes: [scope(HRSS, STREET, { hasData: false, lastSuccessAt: null })], records: [row()] }))
      .toMatchObject({ summary: { caseCount: 1 }, coverage: { state: 'local-only', lastSuccessAt: null } });
  });
});

describe('actual staff workload rather than collected list length', () => {
  it('counts the actual handling day, preserving raw names and distinguishing cases from operations', () => {
    const result = build({ records: [row({ handlingRecords: [event(), event({ handledAt: '2026-12-03 10:00:00', step: '审核' }),
      event({ operator: '窗口乙', handledAt: '2026-12-02 11:00:00', step: '审批' }), event({ handledAt: '2026-11-30 10:00:00' })] })] });
    expect(result.summary).toMatchObject({ caseCount: 1, eventCount: 3, personCount: 2, acceptanceCount: 1, reviewCount: 2 });
    expect(result.people.find(person => person.name === '窗口甲')).toMatchObject({ caseCount: 1, eventCount: 2 });
    expect(result.people.reduce((sum, person) => sum + person.caseCount, 0)).toBe(2);
    expect(result.cases[0]).toMatchObject({ applicationDate: '2026-10-01', historyCount: 4 });
    expect(result.cases[0].history[0].operator).toBe('窗口甲');
    expect(result.daily.map(day => day.eventCount)).toEqual([0, 2, 1]);
    expect(result.stages.find(stage => stage.name === '审核')?.eventCount).toBe(1);
  });
  it('pairs Shenzhen operators and reviewers with their own timestamps, never reception or generic handledAt', () => {
    const result = build({ scopes: [scope(SHENZHEN_SYSTEM_ID, SHENZHEN_POST_MATTER)], records: [row({ applicationNumber: 'SZ-ONE',
      handlingRecords: [event({ operator: '操作甲', operatedAt: '2026-12-01 09:00:00', reviewer: '审批乙', reviewedAt: '2026-12-02 10:00:00',
        handledAt: '2026-12-03 12:00:00', receivedAt: '2026-11-01 08:00:00', step: '审批' }),
      event({ operator: '只有接收', handledAt: '2026-12-02 13:00:00', receivedAt: '2026-12-02 13:00:00', operatedAt: '' })] },
    { systemId: SHENZHEN_SYSTEM_ID, matterId: SHENZHEN_POST_MATTER })] });
    expect(result.events.map(item => [item.personName, item.handledAt, item.role])).toEqual([
      ['审批乙', '2026-12-02 10:00:00', 'reviewer'], ['操作甲', '2026-12-01 09:00:00', 'operator'],
    ]);
    expect(result.summary.eventCount).toBe(2);
    expect(result.coverage.missingTimeCount).toBe(1);
    expect(result.cases[0].history[1].receivedAt).toBe('2026-12-02 13:00:00');
  });
  it('keeps the two source systems and different organizations separate when staff names match', () => {
    const result = build({ scopes: [scope(), scope(SHENZHEN_SYSTEM_ID, SHENZHEN_POST_MATTER)], records: [row(),
      row({ applyBh: 'CASE-TWO', handlingRecords: [event({ organization: '另一街道' })] }, { recordKey: 'case-two' }),
      row({ applicationNumber: 'SZ-ONE', handlingRecords: [event({ operatedAt: '2026-12-02 09:00:00' })] },
        { systemId: SHENZHEN_SYSTEM_ID, matterId: SHENZHEN_POST_MATTER })] });
    expect(result.summary).toMatchObject({ caseCount: 3, eventCount: 3, personCount: 3 });
    expect(new Set(result.people.map(person => person.key)).size).toBe(3);
  });
  it('uses reliable staff identifiers inside each source when available', () => {
    const result = build({ records: [row({ handlingRecords: [event({ operator: '姓名新', operatorId: 'STAFF-1', handledAt: '2026-12-03 10:00:00' }),
      event({ operator: '姓名旧', operatorId: 'STAFF-1' })] })] });
    expect(result.summary.personCount).toBe(1);
    expect(result.people[0]).toMatchObject({ name: '姓名新', eventCount: 2 });
    expect(result.options.people[0].label).toContain('姓名新');
  });
  it('preserves Shenzhen application history without attributing applicant submissions to window staff', () => {
    const result = build({ scopes: [scope(SHENZHEN_SYSTEM_ID, SHENZHEN_POST_MATTER)], records: [row({ applicationNumber: 'SZ-ONE',
      handlingRecords: [event({ operator: '外部申请人', operatedAt: '2026-12-01 08:00:00', stageType: 'shenqing', action: '申请' }),
        event({ operator: '窗口人员', operatedAt: '2026-12-02 09:00:00', stageType: 'shouli', action: '受理' })] },
    { systemId: SHENZHEN_SYSTEM_ID, matterId: SHENZHEN_POST_MATTER })] });
    expect(result.summary).toMatchObject({ caseCount: 1, eventCount: 1, personCount: 1 });
    expect(result.people[0].name).toBe('窗口人员');
    expect(result.coverage.applicationRecordCount).toBe(1);
    expect(result.cases[0].history[0].operator).toBe('外部申请人');
    const internalSubmission = build({ records: [row({ handlingRecords: [event({ action: '提交', step: '受理' })] })] });
    expect(internalSubmission.summary).toMatchObject({ eventCount: 1, acceptanceCount: 1 });
  });
  it('excludes HRSS application nodes without assuming the account id identifies staff', () => {
    const result = build({ records: [row({ name: '申请甲', handlingRecords: [
      event({ step: '申请', operator: '申请甲', operatorId: 'SOURCE-USER-A' }),
      event({ step: '提交申请', operator: '申请乙' }), event({ operator: '窗口人员' }),
    ] })] });
    expect(result.summary).toMatchObject({ eventCount: 1, personCount: 1 });
    expect(result.coverage).toMatchObject({ applicationRecordCount: 2, ambiguousRecordCount: 0 });
    expect(result.cases[0].history.map(item => item.operator)).toEqual(['申请甲', '申请乙', '窗口人员']);
  });
  it('marks same-case applicant/contact matches at other nodes as review-needed without deleting histories or unrelated namesakes', () => {
    const result = build({ records: [row({ name: '同名人员', applyName: '联系人甲', handlingRecords: [
      event({ operator: '同名人员', step: '申请' }), event({ operator: '同名人员', step: '受理', action: '回退' }),
      event({ operator: '联系人甲', step: '审核', operatorId: 'UNKNOWN-USER' }), event({ operator: '窗口甲' }),
    ] }), row({ applyBh: 'CASE-TWO', name: '另一申请人', handlingRecords: [event({ operator: '同名人员' })] }, { recordKey: 'case-two' })] });
    expect(result.coverage).toMatchObject({ applicationRecordCount: 1, ambiguousRecordCount: 2 });
    expect(result.summary).toMatchObject({ caseCount: 2, eventCount: 2, personCount: 2 });
    expect(result.people.some(person => person.name === '联系人甲')).toBe(false);
    expect(result.people.find(person => person.name === '同名人员')?.caseCount).toBe(1);
    expect(result.cases.find(item => item.caseNumber === 'CASE-ONE')?.history).toHaveLength(4);
  });
  it('requires affirmative workflow and agency evidence instead of counting all non-application nodes', () => {
    const result = build({ records: [row({ handlingRecords: [
      event({ operator: '机构未知', organization: '', operatorId: 'ACCOUNT-ID' }),
      event({ operator: '非行政机构', organization: '某市某区运营中心' }),
      event({ operator: '企业人员', organization: '某街道人力资源服务公司' }),
      event({ operator: '外部用户', organization: '公共就业对外服务系统' }),
      event({ operator: '未知步骤', step: '状态变化', organization: '某街道办事处' }),
      event({ operator: '经办甲', organization: '某街道办事处' }),
      event({ operator: '经办乙', organization: '某公共就业服务中心', step: '公示' }),
      event({ operator: '经办丙', organization: '某人力资源局', step: '支付' }),
    ] })] });
    expect(result.summary).toMatchObject({ personCount: 3, eventCount: 3 });
    expect(result.coverage.ambiguousRecordCount).toBe(5);
    expect(result.cases[0].history).toHaveLength(8);
  });
  it('retains automatic, unattributed and incomplete history without adding it to staff rankings', () => {
    const result = build({ records: [row({ handlingRecordStatus: 'failed', handlingRecords: [event(),
      event({ operator: '系统', action: '自动任务' }), event({ operator: '', handledAt: '2026-12-02' }),
      event({ operator: '缺少时间', handledAt: '', receivedAt: '2026-12-02' }),
      event({ operator: '已脱*', handledAt: '2026-12-02' }), event({ operator: { secret: 'discard' } }),
    ] })] });
    expect(result.summary).toMatchObject({ caseCount: 1, eventCount: 1, personCount: 1 });
    expect(result.coverage).toMatchObject({ incompleteCaseCount: 1, automaticRecordCount: 1, missingTimeCount: 1, missingPersonCount: 3 });
    expect(result.cases[0].history).toHaveLength(6);
    expect(JSON.stringify(result)).not.toContain('discard');
  });
  it('does not report an absent optional Shenzhen operator as missing when only an actual reviewer exists', () => {
    const result = build({ scopes: [scope(SHENZHEN_SYSTEM_ID, SHENZHEN_POST_MATTER)], records: [row({ applicationNumber: 'SZ-ONE',
      handlingRecords: [{ reviewer: '审批人', reviewedAt: '2026-12-02 12:00:00' }] }, { systemId: SHENZHEN_SYSTEM_ID, matterId: SHENZHEN_POST_MATTER })] });
    expect(result.summary).toMatchObject({ eventCount: 1, reviewCount: 1 });
    expect(result.coverage).toMatchObject({ missingPersonCount: 0, missingTimeCount: 0 });
  });
});

describe('repeated collection, source aliases and drill filters', () => {
  it('deduplicates Shenzhen aliases and replaces old history with the latest case snapshot', () => {
    const old = row({ applicationNumber: 'SZ-ONE', processNumber: 'SZ-PROCESS', handlingRecords: [event({ operatedAt: '2026-12-01 08:00:00' })] },
      { systemId: SHENZHEN_SYSTEM_ID, matterId: SHENZHEN_POST_MATTER, recordKey: 'post-old', updatedAt: NOW - 1000 });
    const latest = row({ applicationNumber: 'SZ-ONE', processNumber: 'SZ-PROCESS', handlingRecords: [event({ operatedAt: '2026-12-02 09:00:00' }),
      event({ operator: '窗口乙', operatedAt: '2026-12-02 10:00:00' })] },
    { systemId: SHENZHEN_SYSTEM_ID, matterId: SHENZHEN_INSURANCE_MATTER, recordKey: 'insurance-new', updatedAt: NOW });
    const result = build({ scopes: [scope(SHENZHEN_SYSTEM_ID, SHENZHEN_POST_MATTER), scope(SHENZHEN_SYSTEM_ID, SHENZHEN_INSURANCE_MATTER)], records: [old, latest] });
    expect(result.summary).toMatchObject({ authorizedMatterCount: 1, collectedMatterCount: 1, caseCount: 1, eventCount: 2 });
    expect(result.cases).toHaveLength(1);
    expect(result.cases[0].matterId).toBe(SHENZHEN_INSURANCE_MATTER);
    expect(result.events.map(item => item.handledAt)).not.toContain('2026-12-01 08:00:00');
  });
  it('uses stable history ids to suppress duplicate replies but preserves legitimate identical entries with no id', () => {
    const withId = build({ records: [row({ handlingRecords: [event({ sourceRecordId: 'LOG-1' }), event({ sourceRecordId: 'LOG-1' })] })] });
    expect(withId.summary.eventCount).toBe(1);
    const noIds = build({ records: [row({ handlingRecords: [event(), event()] })] });
    expect(noIds.summary.eventCount).toBe(2);
    expect(noIds.cases[0].history).toHaveLength(2);
    const conflict = build({ records: [row({ handlingRecords: [event({ sourceRecordId: 'LOG-1' }), event({ sourceRecordId: 'LOG-1', operator: '冲突人员' })] })] });
    expect(conflict.summary.eventCount).toBe(0);
    expect(conflict.coverage.conflictingRecordCount).toBe(1);
  });
  it('filters every metric and drill row while preserving the full authorized filter choices', () => {
    const records = [row({ handlingRecords: [event(), event({ operator: '窗口乙', handledAt: '2026-12-03 12:00:00' })] })];
    const baseline = build({ records }), personKey = baseline.people.find(person => person.name === '窗口乙')!.key;
    const result = build({ records, filters: { ...filters, personKey } });
    expect(result.summary).toMatchObject({ caseCount: 1, eventCount: 1, personCount: 1 });
    expect(result.events.every(item => item.personName === '窗口乙')).toBe(true);
    expect(result.options.people).toHaveLength(2);
    expect(result.daily.map(day => day.eventCount)).toEqual([0, 0, 1]);
  });
  it('keeps collection range metadata distinct from actual handling dates and does not invent unknown coverage', () => {
    const result = build({ scopes: [scope(HRSS, STREET, { queryRange: { startDate: '2026-10-01', endDate: '2026-10-31', dateBasis: '申请日期' } }),
      scope(HRSS, 'startup-training', { hasData: false, lastSuccessAt: null })], records: [row()] });
    expect(result.summary.eventCount).toBe(1);
    expect(result.coverage).toMatchObject({ state: 'partial', queryRanges: [
      { startDate: '2026-10-01', endDate: '2026-10-31', dateBasis: '申请日期' }, { startDate: null, endDate: null },
    ] });
  });
  it('unions earlier task ranges and shared-matter aliases while retaining real gaps and partial intervals', () => {
    const result = build({ scopes: [scope(SHENZHEN_SYSTEM_ID, SHENZHEN_POST_MATTER, { collectionRanges: [
      { startDate: '2026-01-01', endDate: '2026-01-31', dateBasis: '申请日期' },
      { startDate: '2026-03-01', endDate: '2026-03-31', dateBasis: '申请日期', partial: true },
    ] }), scope(SHENZHEN_SYSTEM_ID, SHENZHEN_INSURANCE_MATTER, { collectionRanges: [
      { startDate: '2026-04-01', endDate: '2026-04-30', dateBasis: '申请日期' },
    ] })] });
    expect(result.coverage.queryRanges).toMatchObject([
      { startDate: '2026-01-01', endDate: '2026-01-31' },
      { startDate: '2026-03-01', endDate: '2026-03-31', partial: true },
      { startDate: '2026-04-01', endDate: '2026-04-30' },
    ]);
    expect(result.coverage.queryGaps).toMatchObject([{ startDate: '2026-02-01', endDate: '2026-02-28', dateBasis: '申请日期' }]);
    expect(result.summary.authorizedMatterCount).toBe(1);
  });
  it('only emits declared business fields while preserving complete opinions and names', () => {
    const result = build({ records: [row({ password: 'PRIVATE', handlingRecords: [event({ token: 'PRIVATE', response: { secret: 'PRIVATE' },
      opinion: '未经打星的办理意见', operator: '办理人员完整姓名', rawResult: '原始通过' })] })] });
    expect(result.events[0]).toMatchObject({ personName: '办理人员完整姓名', opinion: '未经打星的办理意见' });
    expect(result.cases[0].history[0].rawResult).toBe('原始通过');
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });
});

describe('actual collection interval normalization', () => {
  it('merges adjacent full intervals but only resolves the covered part of a partial interval', () => {
    expect(mergeWindowCollectionRanges([
      { startDate: '2026-01-01', endDate: '2026-01-31', partial: true },
      { startDate: '2026-01-05', endDate: '2026-01-10' },
      { startDate: '2026-01-11', endDate: '2026-01-15' },
    ])).toEqual([
      { startDate: '2026-01-01', endDate: '2026-01-04', partial: true },
      { startDate: '2026-01-05', endDate: '2026-01-15' },
      { startDate: '2026-01-16', endDate: '2026-01-31', partial: true },
    ]);
  });
  it('never merges dates with differing semantics or pretends malformed dates are known', () => {
    expect(mergeWindowCollectionRanges([
      { startDate: '2026-02-01', endDate: '2026-02-28', dateBasis: '申请日期' },
      { startDate: '2026-02-01', endDate: '2026-02-28', dateBasis: '办理日期' },
      { startDate: '2026-02-30', endDate: '2026-03-01', dateBasis: '申请日期', partial: true },
    ])).toEqual([
      { startDate: '2026-02-01', endDate: '2026-02-28', dateBasis: '申请日期' },
      { startDate: null, endDate: null, dateBasis: '申请日期', partial: true },
      { startDate: '2026-02-01', endDate: '2026-02-28', dateBasis: '办理日期' },
    ]);
  });
});
