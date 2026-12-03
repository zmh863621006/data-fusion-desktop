import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildWindowWorkload, type WindowWorkloadInput } from '../../core/hrss/window-workload';
import { WindowWorkloadPage, WindowWorkloadPersonDetails, defaultWindowWorkloadFilters, isWindowWorkloadAccessError, type WindowWorkloadViewData } from './WindowWorkloadPage';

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
  it('uses Beijing current-month dates, independently from the executor timezone', () => {
    expect(defaultWindowWorkloadFilters(Date.parse('2026-11-30T16:01:00Z'))).toEqual({ startDate: '2026-12-01', endDate: '2026-12-01' });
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

  it('recognizes authorization changes for clearing retained data without treating ordinary temporary errors as revocation', () => {
    for (const error of [{ code: 'LICENSE_EXPIRED' }, new Error('Error invoking method: LICENSE_MATTER_DENIED'),
      new Error('授权已变化'), new Error('当前授权不包含该事项'), new Error('当前授权不允许查看数据'), new Error('请先激活软件')]) {
      expect(isWindowWorkloadAccessError(error)).toBe(true);
    }
    for (const error of [new Error('本地数据库暂时繁忙'), new Error('NETWORK_ERROR'), new Error('读取统计超时')]) expect(isWindowWorkloadAccessError(error)).toBe(false);
  });
});
