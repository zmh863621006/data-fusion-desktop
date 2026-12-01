import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { createOneWindowWorkbook } from './workbook';
import { oneWindowImportValues } from './import-workbook';

const ad = 'outdoor-advertising-approval', sign = 'storefront-signboard-filing';
const collectedAt = Date.parse('2026-12-01T17:45:30Z');
const commonHeaders = ['申请日期', '申请编号', '', '办结时间', '', '经营者（安全责任人）', '营业执照注册号', '营业执照类别',
  '手机号码', '证件类型', '证件号码', '区', '街道', '社区', '详细地址', '是否影响消防安全', '', '', '', '底板材质',
  '统一社会信用代码', '商事主体名称', '商事主体经营者', '商事主体注册号', '成立日期', '经营场所', '数据批次时间'];
const field = (key: string, label: string) => ({ key, label });
function fixture() {
  return {
    bsnum: '0000123456', receiveNumber: 'OTHER-RECEIVE', statusLabel: '审批通过', finishedAt: '2026-12-01T01:02:03Z',
    applicant: '申报单位', legalPerson: '原站法人', creditCode: '91440300123456789A',
    details: {
      form: { status: 'complete', data: { name: '合成表单', fields: [
        field('apply', '申请日期'), field('operator', '经营者（安全责任人）'), field('approval', '审批编号'), field('filing', '备案编号'),
        field('license', '营业执照注册号'), field('phone', '手机号码'), field('idType', '证件类型'), field('idNo', '证件号码'),
        field('fire', '是否影响消防安全'), field('material', '底板材质'), field('entity', '商事主体名称'),
        field('registeredOperator', '商事主体经营者'), field('registeredNo', '商事主体注册号'),
        field('established', '成立日期'), field('place', '经营场所'),
      ], data: { apply: '2026/12/01', operator: '=安全责任人', approval: '000-APPROVAL', filing: '000-FILING',
        license: '00000123', phone: '0013800000000', idType: '居民身份证', idNo: '00000000000000000X',
        fire: 0, material: '铝板', Qu: '南山区', JieDao: '示例街道', SheQu: '示例社区', XiangXiDiZhi: '示例设施地址',
        entity: '权威主体名称', registeredOperator: '登记经营者', registeredNo: '000009876', established: '2020-01-02', place: '登记经营地址',
        TongYiSheHuiXinYongDaiMa: '91440300123456789A',
        XingShiCaiZhiJiGuiGe: [{ code4: '3.50', code5: 0, code6: 0.08 }],
      } } },
      base: { status: 'complete', data: { fields: [
        { key: 'LEGAL_PERSON', label: '法定代表人', value: '不应用于安全责任人或商事经营者' },
        { key: 'HANDLER_PHONE', label: '办理人联系电话', value: '不得替代手机号码' },
      ] } },
    },
  };
}
async function load(bytes: Buffer) {
  const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(bytes as unknown as ExcelJS.Buffer); return workbook;
}

describe('one-window v1 import template delivery', () => {
  it.each([ad, sign] as const)('keeps the exact 27-column template and literal identifiers for %s', async matterId => {
    const workbook = await load(await createOneWindowWorkbook([fixture(), { ...fixture(), bsnum: '00000002' }], { matterId, collectedAt }));
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['导入数据', '字段说明']);
    const sheet = workbook.worksheets[0], headers = [...commonHeaders];
    headers[2] = matterId === ad ? '审批情况' : '备案情况'; headers[4] = matterId === ad ? '审批编号' : '备案编号';
    ['长度', '宽度', '厚度'].forEach((part, i) => { headers[16+i] = (matterId === ad ? '广告设施' : '招牌') + part + '(m)'; });
    expect((sheet.getRow(1).values as ExcelJS.CellValue[]).slice(1)).toEqual(headers);
    expect(sheet.columnCount).toBe(27); expect(sheet.rowCount).toBe(3);
    expect(sheet.getCell('A2').value).toBe('2026-12-01');
    expect(sheet.getCell('B2').value).toBe('0000123456'); expect(sheet.getCell('B2').type).toBe(ExcelJS.ValueType.String);
    expect(sheet.getCell('D2').value).toBe('2026-12-01 09:02:03');
    expect(sheet.getCell('E2').value).toBe(matterId === ad ? '000-APPROVAL' : '000-FILING');
    expect(sheet.getCell('F2').value).toBe('=安全责任人'); expect(sheet.getCell('F2').type).toBe(ExcelJS.ValueType.String);
    expect(sheet.getCell('G2').value).toBe('00000123'); expect(sheet.getCell('I2').value).toBe('0013800000000');
    expect(sheet.getCell('K2').value).toBe('00000000000000000X');
    expect(sheet.getCell('P2').value).toBe(0); expect(sheet.getCell('Q2').value).toBe(3.5);
    expect(sheet.getCell('R2').value).toBe(0); expect(sheet.getCell('S2').value).toBe(0.08);
    expect(sheet.getCell('T2').value).toBe('铝板'); expect(sheet.getCell('W2').value).toBe('登记经营者');
    expect(sheet.getCell('Y2').value).toBe('2020-01-02'); expect(sheet.getCell('Z2').value).toBe('登记经营地址');
    expect(sheet.getCell('AA2').value).toBe('2026-12-02 01:45:30'); expect(sheet.getCell('AA3').value).toBe(sheet.getCell('AA2').value);
    expect(sheet.getCell('B2').numFmt).toBe('@'); expect(sheet.getCell('Q2').numFmt).toBe('0.00');
    expect(workbook.worksheets[1].getCell('A2').value).toContain('必填：申请编号、数据批次时间');
    expect(workbook.created.getTime()).toBe(collectedAt);
  });

  it('uses only reliable fields and preserves unknowns as blanks rather than people, dates or identifiers from other roles', () => {
    const data = fixture(); data.details.form.data.fields = [];
    data.details.form.data.data = { OperatorName: '这是法人', OperatorPhone: '这是法人电话', EntName: '申报名称',
      AddrComplete: '申报地址', TongYiSheHuiXinYongDaiMa: '91440300123456789A',
      XingShiCaiZhiJiGuiGe: [{ code4: '1.5', code5: 2, code6: 0.1 }] } as never;
    const row = oneWindowImportValues(data, ad, collectedAt);
    for (const index of [0,4,5,6,7,8,9,10,15,19,21,22,23,24,25]) expect(row[index]).toBeNull();
    expect(row[20]).toBe('91440300123456789A');
    expect(row[1]).toBe(data.bsnum);
  });

  it('does not take the first of multiple facilities, round invalid dimensions, or interpret unknown fire safety as no', () => {
    const data = fixture(); data.details.form.data.data.XingShiCaiZhiJiGuiGe.push({ code4: '9', code5: 10, code6: 0.2 });
    data.details.form.data.data.fire = '未知' as never;
    expect(oneWindowImportValues(data, ad, collectedAt).slice(15,19)).toEqual([null,null,null,null]);
    data.details.form.data.data.XingShiCaiZhiJiGuiGe = [{ code4: '1.234', code5: -1, code6: 1000000 }];
    expect(oneWindowImportValues(data, ad, collectedAt).slice(16,19)).toEqual([null,null,null]);
  });

  it('excludes stale retained values and rejects invalid dates instead of inventing missing values', () => {
    const data = fixture(); data.details.form.status = 'failed'; data.finishedAt = '2026-02-30 01:02:03';
    const row = oneWindowImportValues(data, ad, collectedAt);
    expect(row[0]).toBeNull(); expect(row[3]).toBeNull(); expect(row[4]).toBeNull(); expect(row[16]).toBeNull();
    expect(row[5]).toBeNull(); expect(row[20]).toBeNull(); expect(row[22]).toBeNull();
  });

  it('rejects duplicate or missing application identities, wrong matters and invalid batch times before uploading', async () => {
    await expect(createOneWindowWorkbook([fixture(),fixture()], { matterId: ad, collectedAt })).rejects.toThrow('重复申请编号');
    await expect(createOneWindowWorkbook([{ bsnum: '' }], { matterId: sign, collectedAt })).rejects.toThrow('申请编号');
    await expect(createOneWindowWorkbook([fixture()], { matterId: 'unregistered', collectedAt })).rejects.toThrow('对应推送模板');
    await expect(createOneWindowWorkbook([fixture()], { matterId: sign, collectedAt: NaN })).rejects.toThrow('批次时间');
    const empty = await load(await createOneWindowWorkbook([], { matterId: sign, collectedAt }));
    expect(empty.worksheets[0].rowCount).toBe(1);
  });
});
