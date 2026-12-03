import ExcelJS from 'exceljs';
import type { WindowWorkloadData } from '../hrss/window-workload';

/** Export only declared business fields; never serialize the source record or a signed grant. */
export async function createWindowWorkloadWorkbook(data: WindowWorkloadData): Promise<Buffer> {
  if (data.events.length > 200_000 || data.cases.length > 200_000) throw new Error('统计明细过多，请缩小范围后导出');
  if (data.cases.reduce((count, item) => count + item.history.length, 0) > 200_000) throw new Error('原始办理过程过多，请按来源系统或业务事项缩小范围');
  const workbook = new ExcelJS.Workbook();
  workbook.creator = '数据融合助手';
  function sheet(name: string, columns: Array<[string, string]>, rows: readonly object[]) {
    const result = workbook.addWorksheet(name);
    result.columns = columns.map(([key, header]) => ({ key, header, width: /意见|事项|机构|单位/.test(header) ? 36 : 22 }));
    for (const row of rows) result.addRow(Object.fromEntries(columns.map(([key]) => [key, (row as Record<string, unknown>)[key] ?? ''])));
    result.views = [{ state: 'frozen', ySplit: 1 }];
    result.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    result.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF007AFF' } };
    result.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, rows.length + 1), column: columns.length } };
    return result;
  }
  sheet('人员汇总', [['name', '办理人员'], ['organization', '办理机构'], ['systemName', '来源系统'],
    ['caseCount', '涉及办件数'], ['eventCount', '办理次数'], ['acceptanceCount', '受理次数'], ['reviewCount', '审核审批次数'], ['lastHandledAt', '最近办理时间']], data.people);
  sheet('办件列表', [['systemName', '来源系统'], ['matterName', '事项名称'], ['caseNumber', '办件编号'],
    ['subjectName', '申请人或单位'], ['organization', '经办机构'], ['applicationDate', '申请或接收日期'], ['historyCount', '原始办理记录数'], ['historyStatus', '办理记录采集状态']], data.cases);
  const history = sheet('办理记录', [['systemName', '来源系统'], ['matterName', '事项名称'], ['caseNumber', '办件编号'],
    ['operator', '办理人员'], ['organization', '办理机构'], ['handledAt', '原记录办理时间'], ['operatedAt', '操作时间'],
    ['reviewer', '审批人员'], ['reviewedAt', '审批时间'], ['receivedAt', '环节接收时间'], ['completedAt', '环节完成时间'],
    ['step', '办理环节'], ['action', '办理操作'], ['result', '办理结果'], ['rawResult', '原始办理结果'], ['opinion', '办理意见'],
    ['verificationResult','系统核验结果'],['verificationNote','系统核验说明'],
    ['publicityStartedAt', '公示开始时间'], ['stageType', '环节类型代码'], ['withdrawn', '是否撤回'], ['sourceRecordId', '原始记录编号']],
  data.cases.flatMap(item => item.history.map(entry => ({ ...entry, systemName: item.systemName, matterName: item.matterName, caseNumber: item.caseNumber }))));
  history.getCell('A1').note = `统计期间：${data.filters.startDate}至${data.filters.endDate}。本表保留相关办件的完整原始过程，包含统计期外、申请或自动节点；人员汇总只计算筛选期间内可归属的人工操作。`;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
