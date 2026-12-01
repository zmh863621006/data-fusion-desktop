import type { RentalIntakeData, RentalIntakeField, RentalIntakeGroup, RentalIntakeIssue, RentalIntakeMatterId } from './types';
export type { RentalIntakeData, RentalIntakeField, RentalIntakeGroup, RentalIntakeIssue, RentalIntakeMatterId } from './types';

export const RENTAL_INTAKE_SYSTEM_ID = 'shenzhen-one-window';
export const RENTAL_INTAKE_MATTERS: Array<{ id: RentalIntakeMatterId; name: string }> = [
  { id: 'rental-registration', name: '房屋租赁登记' }, { id: 'rental-sublease', name: '房屋租赁转租' },
];
export function isRentalIntakeMatter(id: unknown): id is RentalIntakeMatterId {
  return RENTAL_INTAKE_MATTERS.some(matter => matter.id === id);
}
const options = (...values: string[]) => values.map(value => ({ value, label: value }));
const field = (key: string, label: string, type?: RentalIntakeField['type']): RentalIntakeField => ({ key, label, ...(type ? { type } : {}) });
const partyFields: RentalIntakeField[] = [field('name', '姓名／单位名称'),
  { key: 'type', label: '类型', type: 'select', options: options('个人', '单位') },
  { key: 'idType', label: '证件类型', type: 'select', options: options('身份证', '港澳台通行证', '护照', '他国身份证件', '统一社会信用代码', '组织机构代码', '境外企业', '部队企业', '商业登记证') },
  field('idNumber', '证件号码'), field('phone', '联系电话'), field('address', '通信地址')];
const propertyFields = [field('owner', '产权人或合法使用人'), field('use', '产权使用用途'), field('documentType', '产权材料名称'),
  field('documentNumber', '产权材料号码'), field('area', '产权建筑面积（㎡）', 'number')];
const rentFields = [field('startDate', '租赁开始日期', 'date'), field('endDate', '租赁截止日期', 'date'), field('amount', '合同租金（元）', 'number')];

export function rentalIntakeGroups(matterId: RentalIntakeMatterId): RentalIntakeGroup[] {
  if (!isRentalIntakeMatter(matterId)) throw new Error('房屋受理事项无效');
  const fields: RentalIntakeField[] = [
    ...(matterId === 'rental-sublease' ? [field('originalRegistrationNumber', '原房屋租赁登记备案号')] : []),
    field('address', '出租房屋坐落地址'), field('area', '租赁面积（㎡）', 'number'), field('use', '出租用途'), field('monthlyRent', '月租金（元）', 'number'),
    ...(matterId === 'rental-registration' ? [{ key: 'allowSublease', label: '是否同意转租', type: 'select' as const, options: [{ value: 'yes', label: '是' }, { value: 'no', label: '否' }] }] : []),
    field('landlordAgentName', '出租方受委托人'), field('landlordAgentId', '出租方受托人证件及号码'), field('landlordAgentPhone', '出租方受委托人联系电话'),
    field('tenantAgentName', '承租方受委托人'), field('tenantAgentId', '承租方受托人证件及号码'), field('tenantAgentPhone', '承租方受委托人联系电话'),
    field('landlordSignature', '出租人签章文字'), field('landlordSignedDate', '出租人签署日期', 'date'),
    field('tenantSignature', '承租人签章文字'), field('tenantSignedDate', '承租人签署日期', 'date'), field('receiver', '收件人'), field('reviewer', '复核人'),
  ];
  return structuredClone([
    { key: 'fields', label: '房屋与申请资料', repeatable: false, fields },
    { key: 'landlords', label: '出租方', repeatable: true, fields: partyFields },
    { key: 'tenants', label: '承租方', repeatable: true, fields: partyFields },
    ...(matterId === 'rental-registration' ? [{ key: 'properties', label: '合同产权明细', repeatable: true, fields: propertyFields }] : []),
    { key: 'rents', label: '合同租金明细', repeatable: true, fields: rentFields },
  ] as RentalIntakeGroup[]);
}
export function emptyRentalIntakeData(matterId: RentalIntakeMatterId): RentalIntakeData {
  const data: RentalIntakeData = { fields: {}, landlords: [], tenants: [], properties: [], rents: [] };
  for (const group of rentalIntakeGroups(matterId)) {
    const value = Object.fromEntries(group.fields.map(item => [item.key, '']));
    if (group.key === 'fields') data.fields = value;
    else data[group.key] = [value];
  }
  return data;
}
function plain(input: unknown): input is Record<string, unknown> {
  return Boolean(input) && typeof input === 'object' && !Array.isArray(input)
    && (Object.getPrototypeOf(input) === Object.prototype || Object.getPrototypeOf(input) === null);
}
/** Revalidate every renderer edit in the main process; the import never owns executable selectors. */
export function normalizeRentalIntakeData(matterId: RentalIntakeMatterId, input: unknown): RentalIntakeData {
  if (!plain(input) || Object.keys(input).some(key => !['fields', 'landlords', 'tenants', 'properties', 'rents'].includes(key))) throw new Error('申请资料格式无效');
  const data = emptyRentalIntakeData(matterId), groups = rentalIntakeGroups(matterId);
  for (const group of groups) {
    const keys = group.fields.map(item => item.key);
    const record = (raw: unknown) => {
      if (!plain(raw) || Object.keys(raw).some(key => !keys.includes(key))) throw new Error(`${group.label}包含未知字段`);
      return Object.fromEntries(keys.map(key => {
        const value = raw[key] ?? '';
        if (typeof value !== 'string' || value.length > 2000 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value)) throw new Error(`${group.label}字段格式无效`);
        return [key, value.trim()];
      }));
    };
    if (group.key === 'fields') data.fields = record(input.fields);
    else {
      const values = input[group.key];
      if (!Array.isArray(values) || values.length > 50) throw new Error(`${group.label}最多支持50条明细`);
      data[group.key] = values.map(record);
    }
  }
  if (matterId === 'rental-sublease' && (!Array.isArray(input.properties) || input.properties.length)) throw new Error('转租申请不包含产权明细字段');
  return data;
}
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
/** All applicable document fields are mandatory; no inference of names, identities or signatures. */
export function validateRentalIntakeData(matterId: RentalIntakeMatterId, data: RentalIntakeData): RentalIntakeIssue[] {
  const issues: RentalIntakeIssue[] = [];
  const push = (path: string, label: string, message: string) => issues.push({ path, label, message });
  for (const group of rentalIntakeGroups(matterId)) {
    const records = group.key === 'fields' ? [data.fields] : data[group.key];
    if (!records.length) { push(group.key, group.label, `请补充${group.label}`); continue; }
    records.forEach((record, index) => {
      for (const item of group.fields) {
        const path = group.key === 'fields' ? `fields.${item.key}` : `${group.key}.${index}.${item.key}`;
        const label = group.repeatable ? `${group.label}第${index + 1}项 · ${item.label}` : item.label;
        const value = record[item.key] ?? '';
        if (!value.trim()) { push(path, label, '此项为必填，请补充'); continue; }
        if (item.options && !item.options.some(option => option.value === value)) push(path, label, '请选择有效选项');
        if (item.type === 'number' && (!/^\d+(?:\.\d{1,6})?$/.test(value) || Number(value) < 0 || (item.key === 'area' && Number(value) === 0) || Number(value) > 1e12)) push(path, label, item.key === 'area' ? '请输入有效的正数' : '请输入有效的非负数');
        if (item.type === 'date' && !validDate(value)) push(path, label, '请填写有效日期（YYYY-MM-DD）');
        if ((item.key === 'phone' || item.key.endsWith('Phone')) && !/^[+\d][\d\s()+-]{4,39}$/.test(value)) push(path, label, '联系电话格式无效');
      }
      if (group.key === 'rents' && validDate(record.startDate) && validDate(record.endDate) && record.startDate > record.endDate) push(`rents.${index}.endDate`, `${group.label}第${index + 1}项 · 租赁截止日期`, '截止日期不得早于开始日期');
      if (group.key === 'landlords' || group.key === 'tenants') {
        const personal = ['身份证', '港澳台通行证', '护照', '他国身份证件'];
        const company = ['统一社会信用代码', '组织机构代码', '境外企业', '部队企业', '商业登记证'];
        if (record.idType && ((record.type === '个人' && !personal.includes(record.idType)) || (record.type === '单位' && !company.includes(record.idType)))) push(`${group.key}.${index}.idType`, `${group.label}第${index + 1}项 · 证件类型`, '证件类型与个人／单位类型不匹配');
      }
    });
  }
  return issues;
}
