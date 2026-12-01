import ExcelJS from 'exceljs';
import descriptor from './import-template-v1.json';

export type OneWindowImportMatter = keyof typeof descriptor.templates;
export const isOneWindowImportMatter = (id: string): id is OneWindowImportMatter => Object.hasOwn(descriptor.templates, id);
type Data = Record<string, unknown>;
type Value = string | number | null;
const object = (value: unknown): value is Data => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = (value: unknown): string => typeof value === 'string' ? value.trim()
  : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
const labelKey = (label: string) => label.replace(/[\s\u00a0：:()（）]/g, '').toLowerCase();

/** Ignore stale sections retained after a failed refresh. Only this read's values are projected. */
function section(record: Data, name: string): Data {
  const details = object(record.details) ? record.details : {};
  const part = details[name];
  return object(part) && part.status === 'complete' && object(part.data) ? part.data : {};
}

function fields(record: Data) {
  const form = section(record, 'form');
  const raw = object(form.data) ? form.data : {};
  const display = object(form.displayData) ? form.displayData : {};
  const values = new Map<string, unknown[]>();
  const add = (label: string, value: unknown) => {
    if (value === null || value === undefined || value === '') return;
    const key = labelKey(label);
    values.set(key, [...(values.get(key) ?? []), value]);
  };
  if (Array.isArray(form.fields)) for (const definition of form.fields) {
    if (object(definition) && typeof definition.key === 'string' && typeof definition.label === 'string') {
      add(definition.label, display[definition.key] ?? raw[definition.key]);
    }
  }
  const base = section(record, 'base');
  if (Array.isArray(base.fields)) for (const field of base.fields) {
    if (object(field) && typeof field.label === 'string') add(field.label, field.value);
  }
  const get = (labels: string[], knownKey?: string): unknown => {
    for (const label of labels) {
      const candidates = values.get(labelKey(label)) ?? [];
      // Conflicting values cannot be collapsed into a single authoritative value.
      if (candidates.length) return candidates.every(value => JSON.stringify(value) === JSON.stringify(candidates[0])) ? candidates[0] : null;
    }
    return knownKey ? display[knownKey] ?? raw[knownKey] ?? null : null;
  };
  return { get, raw, display };
}

function sourceDate(value: unknown, time = false): string | null {
  const input = text(value);
  if (/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(input)) {
    const instant = Date.parse(input);
    return Number.isFinite(instant) ? beijingTime(instant).slice(0, time ? 19 : 10) : null;
  }
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(input);
  if (!match || time && match[4] === undefined) return null;
  const [, y, m, d, h = '00', min = '00', s = '00'] = match;
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${h.padStart(2, '0')}:${min}:${s}Z`;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== iso.slice(0, 19)) return null;
  return time ? iso.slice(0, 19).replace('T', ' ') : iso.slice(0, 10);
}

function beijingTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0 || !Number.isFinite(new Date(timestamp + 8 * 3600_000).getTime())) {
    throw new Error('数据批次时间无效');
  }
  return new Date(timestamp + 8 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
}

function dimension(value: unknown): number | null {
  const input = text(value);
  if (!/^\d+(?:\.\d{1,2})?$/.test(input)) return null;
  const number = Number(input);
  return number <= 999999.99 ? number : null;
}

function fireSafety(value: unknown): number | null {
  if (value === false || value === 0 || ['0', '否'].includes(text(value))) return 0;
  if (value === true || value === 1 || ['1', '是'].includes(text(value))) return 1;
  return null;
}

/** One application per row. Different people/numbers/addresses are never substituted. */
export function oneWindowImportValues(record: Data, matterId: OneWindowImportMatter, collectedAt: number): Value[] {
  const { get, raw, display } = fields(record);
  const advertising = matterId === 'outdoor-advertising-approval';
  const values: Record<string, unknown> = {
    applyDate: sourceDate(get(['申请日期'], 'ShenQingRiQi')),
    // BSNUM is the persisted source identity; a receive number can change between processing stages.
    applyNo: text(record.bsnum),
    [advertising ? 'approvalStatus' : 'filingStatus']: get([advertising ? '审批情况' : '备案情况']) ?? record.statusLabel,
    finishTime: sourceDate(get(['办结时间']) ?? record.finishedAt, true),
    [advertising ? 'approvalNo' : 'filingNo']: get([advertising ? '审批编号' : '备案编号']),
    operatorName: get(['经营者（安全责任人）', '经营者(安全责任人)', '安全责任人']),
    licenseRegNo: get(['营业执照注册号']), licenseType: get(['营业执照类别']),
    mobile: get(['手机号码']), idType: get(['证件类型']), idNo: get(['证件号码']),
    districtName: get(['区'], 'Qu'), streetName: get(['街道'], 'JieDao'), communityName: get(['社区'], 'SheQu'),
    detailAddress: get(['详细地址'], 'XiangXiDiZhi'),
    isFireSafety: fireSafety(get(['是否影响消防安全'])),
    baseMaterial: get(['底板材质']),
    // These must be explicitly named registry values. A legal person is not necessarily an operator.
    creditCode: get(['统一社会信用代码'], 'TongYiSheHuiXinYongDaiMa'),
    entityName: get(['商事主体名称']), entityOperatorName: get(['商事主体经营者']),
    entityRegNo: get(['商事主体注册号']), establishDate: sourceDate(get(['成立日期'])),
    businessPlace: get(['经营场所']), dataBatchTime: beijingTime(collectedAt),
  };
  const specs = display.XingShiCaiZhiJiGuiGe ?? raw.XingShiCaiZhiJiGuiGe;
  // v1 is a single-application schema. Never take just the first of several facilities.
  const single = Array.isArray(specs) && specs.length === 1 && object(specs[0]) ? specs[0] : null;
  for (const [index, word] of ['长度', '宽度', '厚度'].entries()) {
    const prefix = advertising ? 'ad' : 'sign';
    const key = prefix + ['Length', 'Width', 'Thickness'][index];
    const value = Array.isArray(specs) && specs.length > 1 ? null
      : get([`${advertising ? '广告设施' : '招牌'}${word}(m)`, `${advertising ? '广告设施' : '招牌'}${word}`]) ?? single?.['code' + (index + 4)];
    values[key] = dimension(value);
  }
  return descriptor.templates[matterId].fields.map(field => {
    const value = values[field.jsonField];
    if (field.jsonField === 'applyNo' && (!text(value) || text(value).length > 64)) throw new Error('申请编号缺失或超过64个字符，无法生成推送表格');
    if (['isFireSafety', 'adLength', 'adWidth', 'adThickness', 'signLength', 'signWidth', 'signThickness'].includes(field.jsonField)) {
      return typeof value === 'number' ? value : null;
    }
    const result = text(value);
    if ('maxLength' in field && field.maxLength && result.length > field.maxLength) return null;
    if (field.jsonField === 'creditCode' && result && !/^[0-9A-Z]{18}$/i.test(result)) return null;
    return result || null;
  });
}

/** Embedded copies preserve the user's two sheets, headings, styles and field documentation. */
export async function createOneWindowImportWorkbook(records: readonly object[], options: {
  matterId: OneWindowImportMatter; collectedAt: number;
}): Promise<Buffer> {
  if (!isOneWindowImportMatter(options.matterId)) throw new Error('当前事项没有对应推送模板');
  const template = descriptor.templates[options.matterId];
  const seen = new Set<string>();
  const values = records.map(record => {
    if (!object(record)) throw new Error('办件详情格式无效');
    const row = oneWindowImportValues(record, options.matterId, options.collectedAt);
    const key = String(row[1]);
    if (seen.has(key)) throw new Error('同一批次存在重复申请编号，无法生成推送表格');
    seen.add(key); return row;
  });
  beijingTime(options.collectedAt);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(template.templateBase64, 'base64') as unknown as ExcelJS.Buffer);
  const sheet = workbook.worksheets[0];
  const headers = sheet.getRow(1).values;
  if (sheet.name !== descriptor.dataSheet || !Array.isArray(headers) || headers.slice(1).join('\0') !== template.fields.map(field => field.header).join('\0')) {
    throw new Error('推送模板表头无效');
  }
  const styles = template.dataStyles;
  for (const [index, rowValues] of values.entries()) {
    const row = sheet.getRow(index + 2); row.height = template.dataRowHeight;
    rowValues.forEach((value, column) => {
      const cell = row.getCell(column + 1); cell.style = structuredClone(styles[column]) as unknown as Partial<ExcelJS.Style>;
      // ExcelJS string cells stay literal even when the text begins with '='.
      cell.value = value;
    });
    row.getCell(16).dataValidation = { type: 'list', allowBlank: true, formulae: ['"0,1"'] };
  }
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(1, values.length + 1), column: 27 } };
  workbook.creator = '数据融合助手';
  workbook.created = new Date(options.collectedAt); workbook.modified = new Date(options.collectedAt);
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  if (bytes.length > descriptor.maxFileBytes) throw new Error('本次推送表格超过50MiB，请缩小日期范围');
  return bytes;
}
