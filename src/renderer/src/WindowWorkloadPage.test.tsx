import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildWindowWorkload, type WindowWorkloadInput } from '../../core/hrss/window-workload';
import { WindowWorkloadPage, WindowWorkloadPeopleTable, WindowWorkloadPersonDetails, WindowWorkloadHistoryTable, defaultWindowWorkloadFilters, isWindowWorkloadAccessError, windowWorkloadPeoplePage, type WindowWorkloadViewData } from './WindowWorkloadPage';

const now = Date.parse('2026-12-03T03:00:00Z');
const filters = { startDate: '2026-12-01', endDate: '2026-12-03' };
const scope = { systemId: 'guangdong-hrss', matterId: 'startup-training', matterName: '创业培训', hasData: false, lastSuccessAt: null };
function build(input: Partial<WindowWorkloadInput> = {}) { return buildWindowWorkload({ filters, scopes: [scope], records: [], now, ...input }); }
const collected = () => build({ scopes: [{ ...scope, hasData: true, lastSuccessAt: now - 60_000,
  queryRange: { startDate: '2026-11-01', endDate: '2026-12-03', dateBasis: '申请日期' } }], records: [{
  systemId: scope.systemId, matterId: scope.matterId, recordKey: 'fixture-business-key', data: {
    applyBh: 'DEMO-APPLICATION-001', applyDate: '2026-11-02', unitName: '测试单位', handlingRecordStatus: 'collected',
    handlingRecords: [{ sourceRecordId: 'fixture-log-1', operator: '经办甲', organization: '测试街道',
      handledAt: '2026-12-02 08:09:10', step: '受理', action: '受理通过', result: '通过', opinion: '完整意见', token: 'SECRET' },
    { sourceRecordId: 'fixture-log-2', operator: '审核乙', organization: '测试街道', handledAt: '2026-12-03 09:10:11',
      step: '审核', action: '审核通过', opinion: '完整审核意见', accessToken: 'SECRET' }],
  },
}] });

describe('window personnel dashboard presentation', () => {
  it('uses Beijing current-year dates, independently from the executor timezone', () => {
    expect(defaultWindowWorkloadFilters(Date.parse('2026-11-30T16:01:00Z'))).toEqual({ startDate: '2026-01-01', endDate: '2026-12-01' });
  });

  it('offers a genuine loading state without fabricating staff workload', () => {
    const html = renderToStaticMarkup(<WindowWorkloadPage load={async () => build()} onClose={() => {}} />);
    expect(html).toContain('窗口人员办件看板');
    expect(html).toContain('正在整理本地办理记录');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('关闭窗口人员看板');
    expect(html).not.toContain('查看办件');
    expect(html).not.toContain('导出报表');
  });

  it('distinguishes unsampled metrics from a successful empty collection', () => {
    const unsampled = renderToStaticMarkup(<WindowWorkloadPage load={async () => build()} initialData={build()} />);
    expect(unsampled).toContain('等待首次回流');
    expect(unsampled).toContain('<strong>—<small>件</small>');
    const zero = build({ scopes: [{ ...scope, hasData: true, lastSuccessAt: now }] });
    const known = renderToStaticMarkup(<WindowWorkloadPage load={async () => zero} initialData={zero} />);
    expect(known).toContain('<strong>0<small>件</small>');
    expect(known).toContain('所选期间暂无可统计的人员办理记录');
    expect(known).not.toContain('等待首次回流');
  });

  it('renders original staff names, date scope, workload charts and accessible drilldown controls', () => {
    const data = collected();
    const html = renderToStaticMarkup(<WindowWorkloadPage load={async () => data} initialData={data} onExport={async () => null} />);
    for (const label of ['涉及办件数', '办理次数', '受理次数', '审核审批次数', '参与人员数', '事项采集覆盖',
      '经办甲', '审核乙', '测试街道', '2026-12-01', '2026-12-03', '人员办理量排行', '每日办理趋势', '事项分布',
      '人员汇总', '各事项采集日期范围', '2026-11-01', '申请日期', '导出报表', '同一办件可由多人办理']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('查看经办甲的办件明细');
    expect(html).toContain('role="region"');
    expect(html).toContain('tabindex="0"');
    expect(html).not.toContain('SECRET');
    expect(html).not.toContain('经**');
    expect(html).not.toContain('fixture-business-key');
  });

  it('explains truncated detail previews while retaining complete aggregate counts and source history', () => {
    const data: WindowWorkloadViewData = { ...collected(), detailLimit: 100, detailsTruncated: true, caseTotal: 110, eventTotal: 220 };
    const html = renderToStaticMarkup(<WindowWorkloadPersonDetails data={data} />);
    for (const value of ['明细预览最多显示 100 条', '110', '220', '汇总按全部记录统计', '经办甲', '审核乙', '完整意见', '完整审核意见',
      'DEMO-APPLICATION-001', '包含其他办理人员和统计期外的记录', '本期人员办理记录']) {
      expect(html).toContain(value);
    }
    expect(html).toContain('<details>');
    expect(html).not.toContain('SECRET');
    expect(html).not.toContain('fixture-log');
  });

  it('labels a clipped case history as a preview rather than a complete process', () => {
    const data = collected();
    const preview: WindowWorkloadViewData = { ...data, cases: data.cases.map(item => ({ ...item, historyCount: 220, historyTruncated: true, history: item.history.slice(0, 1) })) };
    const html = renderToStaticMarkup(<WindowWorkloadPersonDetails data={preview} />);
    expect(html).toContain('当前仅展示前 1 条过程，共 220 条');
    expect(html).toContain('完整内容可从业务台账导出');
    expect(html).not.toContain('此处保留办件完整过程');
  });
  it('does not build collapsed yearly case-history tables, while the opened table preserves every allowed record', () => {
    const original = collected(), record = original.cases[0];
    const history = Array.from({ length: 100 }, (_, index) => ({ ...record.history[0], sourceRecordId: `history-${index}`, opinion: `仅历史包含的意见-${index}` }));
    const data = { ...original, events: [], cases: Array.from({ length: 100 }, (_, index) => ({ ...record, key: `case-${index}`, historyCount: 100, history })) };
    const collapsed = renderToStaticMarkup(<WindowWorkloadPersonDetails data={data} />);
    expect((collapsed.match(/<details>/g) ?? [])).toHaveLength(100);
    expect(collapsed).not.toContain('仅历史包含的意见');
    expect((collapsed.match(/<table>/g) ?? [])).toHaveLength(1); // Only the small, already capped personnel event preview.
    const opened = renderToStaticMarkup(<WindowWorkloadHistoryTable record={data.cases[0]} />);
    expect(opened).toContain('仅历史包含的意见-0'); expect(opened).toContain('仅历史包含的意见-99');
    expect((opened.match(/<tr>/g) ?? [])).toHaveLength(101);
    expect(data.cases[0].history).toHaveLength(100);
  });

  it('recognizes authorization changes for clearing retained data without treating ordinary temporary errors as revocation', () => {
    for (const error of [{ code: 'LICENSE_EXPIRED' }, new Error('Error invoking method: LICENSE_MATTER_DENIED'),
      new Error('授权已变化'), new Error('当前授权不包含该事项'), new Error('当前授权不允许查看数据'), new Error('请先激活软件')]) {
      expect(isWindowWorkloadAccessError(error)).toBe(true);
    }
    for (const error of [new Error('本地数据库暂时繁忙'), new Error('NETWORK_ERROR'), new Error('读取统计超时')]) expect(isWindowWorkloadAccessError(error)).toBe(false);
  });
  it('never renders cached personnel or event details when independent permission checks deny access', () => {
    const data = collected();
    const html = renderToStaticMarkup(<WindowWorkloadPage load={async () => data} initialData={data}
      access={{ status: 'denied', allowExport: false }} onExport={async () => null} />);
    expect(html).not.toContain('经办甲'); expect(html).not.toContain('审核乙'); expect(html).not.toContain('完整意见');
    expect(html).not.toContain('DEMO-APPLICATION-001');
    expect(html).toContain('<strong>—<small>件</small>');
  });
  it('retains confirmed local statistics with a visible permission-pending notice on transient errors', () => {
    const data = collected();
    const html = renderToStaticMarkup(<WindowWorkloadPage load={async () => data} initialData={data}
      access={{ status: 'unconfirmed', scopeKey: 'confirmed-scope', allowExport: false }} onExport={async () => null} />);
    expect(html).toContain('经办甲'); expect(html).toContain('权限暂待确认'); expect(html).toContain('暂不可导出');
    expect(html).toMatch(/class="primary" disabled="" aria-busy="false"/);
  });
  it('paginates the personnel summary at 20 rows without slicing aggregate data', () => {
    const base = collected(), template = base.people[0];
    const people = Array.from({ length: 55 }, (_, index) => ({ ...template, key: `person-${index}`, name: `测试人员${String(index + 1).padStart(2, '0')}` }));
    const html = renderToStaticMarkup(<WindowWorkloadPeopleTable people={people} hasEvidence onOpenPerson={() => {}} />);
    expect((html.match(/<th scope="row">/g) ?? [])).toHaveLength(20);
    expect(html).toContain('测试人员20'); expect(html).not.toContain('测试人员21');
    expect(html).toContain('共 55 人'); expect(html).toContain('人员表每页条数');
    for (const size of [20, 50, 100]) expect(html).toContain(`value="${size}"`);
    const last = windowWorkloadPeoplePage(people, 3, 20);
    expect(last).toMatchObject({ total: 55, pageCount: 3, page: 3, start: 41, end: 55 });
    expect(last.rows).toHaveLength(15);
    expect(windowWorkloadPeoplePage(people, 99, 50)).toMatchObject({ page: 2, start: 51, end: 55 });
    expect(windowWorkloadPeoplePage(people, 1, 100).rows).toHaveLength(55);
    expect(windowWorkloadPeoplePage(people, 1, 20, '测试人员55')).toMatchObject({ total: 1, pageCount: 1 });
    expect(people).toHaveLength(55);
    const data = { ...base, people, summary: { ...base.summary, personCount: people.length } };
    const full = renderToStaticMarkup(<WindowWorkloadPage load={async () => data} initialData={data} />);
    expect(full).toContain('<strong>55<small>人</small>');
    expect((full.match(/class="ww-rank"/g) ?? [])).toHaveLength(8);
  });
  it('shows the largest business contributions before taking the first eight chart rows', () => {
    const base = collected();
    const data = { ...base, matters: Array.from({ length: 10 }, (_, index) => ({ ...base.matters[0], key: `matter-${index}`, name: `事项${index}`, eventCount: index + 1 })) };
    const html = renderToStaticMarkup(<WindowWorkloadPage load={async () => data} initialData={data} />);
    const chart = html.slice(html.indexOf('ww-distribution-bars'));
    expect(chart.indexOf('title="事项9"')).toBeLessThan(chart.indexOf('title="事项8"'));
    expect(chart).toContain('title="事项9"'); expect(chart).not.toContain('title="事项0"');
  });
  it('shows understated role review and real collection gaps rather than claiming annual coverage from the latest task', () => {
    const data = collected();
    data.coverage.ambiguousRecordCount = 2;
    data.coverage.queryRanges = [{ systemId: scope.systemId, matterId: scope.matterId, matterName: scope.matterName,
      startDate: '2026-01-01', endDate: '2026-01-31', partial: true }];
    data.coverage.queryGaps = [{ systemId: scope.systemId, matterId: scope.matterId, matterName: scope.matterName,
      startDate: '2026-02-01', endDate: '2026-02-28' }];
    const html = renderToStaticMarkup(<WindowWorkloadPage load={async () => data} initialData={data} />);
    for (const label of ['两系统办件对比', '工作人员办理次数', '人员身份待核对', '原始办理过程仍保留', '有缺项', '区间空档', '2026-02-28']) expect(html).toContain(label);
    expect(html).not.toContain('role="alert"');
  });
});
