import ExcelJS from 'exceljs';
import { expect, it } from 'vitest';
import { buildWindowWorkload } from '../hrss/window-workload';
import { createWindowWorkloadWorkbook } from './window-workload-workbook';

it('exports separate people, cases and events with complete names and no undeclared secrets', async () => {
  const systemId = 'guangdong-hrss', matterId = 'enterprise-hiring-difficult-personnel-subsidy';
  const data = buildWindowWorkload({ filters: { startDate: '2026-12-01', endDate: '2026-12-03' },
    scopes: [{ systemId, matterId, matterName: '测试事项', hasData: true, lastSuccessAt: 1 }], records: [
      { systemId, matterId, recordKey: 'one-case', data: { applyBh: 'one-case', unitName: '测试单位', token: 'PRIVATE-TOKEN',
        handlingRecordStatus: 'collected', handlingRecords: [
          { operator: '完整姓名甲', organization: '示例街道办事处', handledAt: '2026-12-02 08:00:00', step: '受理', action: '受理', opinion: '完整办理意见', rawResult: '原始办理结果文本', publicityStartedAt: '2026-12-02 10:00:00', verificationResult:'系统核验通过',verificationNote:'完整核验说明', secret: 'PRIVATE-SECRET' },
          { operator: '完整姓名乙', organization: '示例街道办事处', handledAt: '2026-12-02 09:00:00', step: '审核', action: '审核' },
        ] } },
    ] });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(await createWindowWorkloadWorkbook(data)).buffer);
  expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['人员汇总', '办件列表', '办理记录']);
  expect(workbook.getWorksheet('人员汇总')!.actualRowCount).toBe(3);
  expect(workbook.getWorksheet('办件列表')!.actualRowCount).toBe(2);
  expect(workbook.getWorksheet('办理记录')!.actualRowCount).toBe(3);
  const text = JSON.stringify(workbook.worksheets.map(sheet => sheet.getSheetValues()));
  expect(text).toContain('完整姓名甲'); expect(text).toContain('完整姓名乙'); expect(text).toContain('完整办理意见');
  expect(text).toContain('原始办理结果文本'); expect(text).toContain('2026-12-02 10:00:00');
  expect(text).toContain('系统核验通过');expect(text).toContain('完整核验说明');
  expect(text).not.toContain('PRIVATE-');
});
