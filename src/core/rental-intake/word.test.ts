import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { extractLegacyRentalWord, parseRentalApplicationText, parseRentalWord } from './word';
import { emptyRentalIntakeData, normalizeRentalIntakeData, rentalIntakeGroups, validateRentalIntakeData } from './schema';

function legacy(text: string, macro = false): Buffer {
  const bytes = Buffer.alloc(19 * 512), header = bytes.subarray(0, 512);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(header);
  header.writeUInt16LE(3, 26); header.writeUInt16LE(0xfffe, 28); header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44); header.writeUInt32LE(1, 48); header.writeUInt32LE(4096, 56); header.writeUInt32LE(0xfffffffe, 60);
  header.writeUInt32LE(0xfffffffe, 68); header.fill(0xff, 76); header.writeUInt32LE(0, 76);
  const fat = bytes.subarray(512, 1024); fat.fill(0xff); fat.writeUInt32LE(0xfffffffd, 0); fat.writeUInt32LE(0xfffffffe, 4);
  for (let i = 2; i < 18; i++) fat.writeUInt32LE(i === 9 || i === 17 ? 0xfffffffe : i + 1, i * 4);
  const directory = bytes.subarray(1024, 1536);
  const entry = (index: number, name: string, type: number, sid: number, size: number) => {
    const row = directory.subarray(index * 128, (index + 1) * 128), key = Buffer.from(name + '\0', 'utf16le'); key.copy(row);
    row.writeUInt16LE(key.length, 64); row[66] = type; row.writeUInt32LE(sid, 116); row.writeBigUInt64LE(BigInt(size), 120);
  };
  entry(0, 'Root Entry', 5, 0xfffffffe, 0); entry(1, 'WordDocument', 2, 2, 4096); entry(2, '1Table', 2, 10, 4096);
  if (macro) entry(3, 'VBA', 1, 0xfffffffe, 0);
  const word = bytes.subarray(1536, 5632); word.writeUInt16LE(0xa5ec, 0); word.writeUInt16LE(0xc1, 2); word.writeUInt16LE(0x200, 10);
  word.writeUInt32LE(text.length, 76); word.writeUInt32LE(0, 418); word.writeUInt32LE(21, 422); Buffer.from(text, 'utf16le').copy(word, 512);
  const table = bytes.subarray(5632); table[0] = 2; table.writeUInt32LE(16, 1); table.writeUInt32LE(0, 5); table.writeUInt32LE(text.length, 9); table.writeUInt32LE(512, 15);
  return bytes;
}
const p = (text: string) => `<w:p><w:r><w:t>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</w:t></w:r></w:p>`;
async function docx(rows: string[][], title = '深圳市房屋租赁登记备案申请表') {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p(title)}<w:tbl>${rows.map(row => `<w:tr>${row.map(cell => `<w:tc>${p(cell)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('local Word rental intake', () => {
  it('leaves conflicting values blank so unresolved ambiguity cannot pass editable-preview validation', () => {
    const result = parseRentalApplicationText('深圳市房屋租赁登记备案申请表\n出租房屋坐落地址\t合成甲路\n出租房屋坐落地址\t合成乙路\n出租房屋坐落地址\t合成甲路', 'rental-registration');
    expect(result.data.fields.address).toBe('');
    expect(validateRentalIntakeData('rental-registration', result.data).some(issue => issue.path === 'fields.address')).toBe(true);
  });
  it('reads a real binary Word piece table rather than scanning binary strings', async () => {
    const text = '深圳市房屋租赁登记备案申请表\r出租人\x07张三\x07单位\x07□组织机构代码□社会信用代码\x07证件号码：\x07\x07个人\x07☑公民身份证□护照\x07证件号码：\x07001234567890123456\x07通信地址\x07测试路一号\x07联系电话\x07013800000000\x07';
    expect(extractLegacyRentalWord(legacy(text))).toContain('出租人\t张三');
    const parsed = await parseRentalWord(legacy(text), '申请表.doc', 'rental-registration');
    expect(parsed.data.landlords[0]).toMatchObject({ name: '张三', type: '个人', idType: '身份证', idNumber: '001234567890123456', phone: '013800000000' });
    expect(parsed.issues.some(issue => issue.path === 'tenants.0.name')).toBe(true);
  });
  it('does not turn blank form labels or unchecked choices into user data', () => {
    const result = parseRentalApplicationText('出租人\t\t单位\t□组织机构代码□社会信用代码\t证件号码：\t个人\t□公民身份证□港澳台通行证\t证件号码：\t通信地址\t联系电话\t受委托人\t联系电话\t受托人证件及号码\t承租人\t通信地址\t联系电话\t是否同\n意转租\t□是 □否\t出租人（签章）：\n年 月 日\t承租人（签章）：\n年 月 日\t收件人：\t复核人：\t深圳市房屋租赁登记备案申请表', 'rental-registration');
    expect(Object.values(result.data.landlords[0]).every(value => value === '')).toBe(true);
    expect(Object.values(result.data.fields).every(value => value === '')).toBe(true);
    expect(result.issues.length).toBeGreaterThan(35);
  });
  it('parses separated table values, dates, selected alternatives and signatures', async () => {
    const bytes = await docx([['出租人', '甲单位'], ['单位', '☑社会信用代码□组织机构代码'], ['证件号码', '001122334455667788'],
      ['个人', '□公民身份证□护照'], ['证件号码', ''], ['通信地址', '测试地址'], ['联系电话', '0755-12345678'],
      ['受委托人', '甲经办', '联系电话', '13800000000'], ['受托人证件及号码', '身份证：00001234'],
      ['承租人', '乙'], ['个人', '☑公民身份证'], ['证件号码', '000012345678901234'], ['通信地址', '乙地址'], ['联系电话', '13900000000'],
      ['出租房屋坐落地址', '测试街道1号'], ['租赁面积（㎡）', '80'], ['出租用途', '办公'], ['月租金（元）', '2000'],
      ['是否同意转租', '□是 ☑否'], ['租赁期限', '2026年12月1日至2027年11月30日'],
      ['出租人（签章）：甲单位 2026年12月1日', '承租人（签章）：乙 2026年12月1日'], ['收件人：工作人员甲', '复核人：工作人员乙']]);
    const result = await parseRentalWord(bytes, '登记.docx', 'rental-registration');
    expect(result.data.landlords[0]).toMatchObject({ name: '甲单位', type: '单位', idType: '统一社会信用代码', idNumber: '001122334455667788' });
    expect(result.data.fields).toMatchObject({ address: '测试街道1号', area: '80', monthlyRent: '2000', allowSublease: 'no', landlordSignature: '甲单位', landlordSignedDate: '2026-12-01', receiver: '工作人员甲', reviewer: '工作人员乙' });
    expect(result.data.rents[0]).toEqual({ startDate: '2026-12-01', endDate: '2027-11-30', amount: '' });
    expect(result.warnings.some(warning => warning.includes('不同字段'))).toBe(true);
  });
  it('preserves explicit repeated detail rows and their leading zeros', async () => {
    const result = await parseRentalWord(await docx([['出租方信息'], ['序号', '姓名', '类型', '证件类型', '证件号码', '联系电话', '通信地址'],
      ['1', '甲', '个人', '身份证', '00123', '013800000000', '甲路'], ['2', '乙', '单位', '社会信用代码', '000456', '0755-12345678', '乙路'],
      ['承租方信息'], ['姓名', '类型', '证件类型', '证件号码', '联系电话', '通信地址'], ['丙', '个人', '护照', 'E00001', '13900000000', '丙路'],
      ['合同租金明细信息'], ['开始时间', '截止时间', '合同租金（元）'], ['2026-12-01', '2027-01-01', '1000'], ['2027-01-02', '2027-02-01', '1500']]), '多明细.docx', 'rental-registration');
    expect(result.data.landlords).toHaveLength(2); expect(result.data.landlords[1].idNumber).toBe('000456');
    expect(result.data.tenants[0].name).toBe('丙'); expect(result.data.rents).toHaveLength(2); expect(result.data.rents[1].amount).toBe('1500');
  });
  it('refuses wrong templates, encrypted Word, macros and malformed binary chains', async () => {
    await expect(parseRentalWord(await docx([], '深圳市房屋租赁转租登记备案申请表'), '转租.docx', 'rental-registration')).rejects.toThrow('不一致');
    await expect(parseRentalWord(await docx([], '任意文档'), '文档.docx', 'rental-registration')).rejects.toThrow('标题');
    const encrypted = legacy('深圳市房屋租赁登记备案申请表'); encrypted.writeUInt16LE(0x300, 1536 + 10);
    expect(() => extractLegacyRentalWord(encrypted)).toThrow('加密');
    expect(() => extractLegacyRentalWord(legacy('深圳市房屋租赁登记备案申请表', true))).toThrow('宏');
    const cyclic = legacy('深圳市房屋租赁登记备案申请表'); cyclic.writeUInt32LE(1, 512 + 4);
    expect(() => extractLegacyRentalWord(cyclic)).toThrow('准确读取');
    await expect(parseRentalWord(Buffer.alloc(10 * 1024 * 1024 + 1), '大文件.doc', 'rental-registration')).rejects.toThrow('10MB');
    const zip = new JSZip(); zip.file('word/vbaProject.bin', 'macro'); zip.file('word/document.xml', '<x/>');
    await expect(parseRentalWord(await zip.generateAsync({ type: 'nodebuffer' }), '宏.docx', 'rental-registration')).rejects.toThrow('宏');
  });
  it('keeps conflicting identities reviewable and does not guess a certificate type from digits', () => {
    const result = parseRentalApplicationText('深圳市房屋租赁登记备案申请表\n出租人\t甲\t单位\t证件号码\t001234\t个人\t证件号码\t000567\t承租人\t乙\t证件号码\t000890', 'rental-registration');
    expect(result.issues.some(issue => issue.path === 'landlords.0.idNumber' && issue.message.includes('多个'))).toBe(true);
    expect(result.data.tenants[0].idType).toBe('');
    expect(result.data.tenants[0].type).toBe('');
  });
  it('rejects XML declarations and suspicious compressed output before parsing any fields', async () => {
    const zip = new JSZip();
    zip.file('word/document.xml', '<!DOCTYPE word [<!ENTITY x SYSTEM "file:///secret">]><word>&x;</word>');
    await expect(parseRentalWord(await zip.generateAsync({ type: 'nodebuffer' }), '实体.docx', 'rental-registration')).rejects.toThrow('准确读取');
    const oversized = new JSZip(); oversized.file('word/document.xml', 'a'.repeat(8_000_001));
    await expect(parseRentalWord(await oversized.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), '过大.docx', 'rental-registration')).rejects.toThrow('正文内容过大');
  });
});

describe('rental intake required schema', () => {
  it('requires every applicable document business field and the source detail supplement', () => {
    const data = emptyRentalIntakeData('rental-registration'), issues = validateRentalIntakeData('rental-registration', data);
    for (const path of ['landlords.0.name', 'tenants.0.idType', 'fields.landlordAgentName', 'fields.landlordSignature', 'fields.receiver', 'fields.reviewer', 'properties.0.documentNumber', 'rents.0.amount']) expect(issues.some(issue => issue.path === path)).toBe(true);
    const sublease = rentalIntakeGroups('rental-sublease');
    expect(sublease.some(group => group.key === 'properties')).toBe(false);
    expect(sublease[0].fields.some(field => field.key === 'originalRegistrationNumber')).toBe(true);
  });
  it('checks conditional identity choices, real dates, decimal amounts and renderer input bounds', () => {
    const data = emptyRentalIntakeData('rental-registration'); data.landlords[0] = { ...data.landlords[0], name: '甲', type: '个人', idType: '统一社会信用代码' };
    data.rents[0] = { startDate: '2026-02-30', endDate: '2026-01-01', amount: 'NaN' };
    const issues = validateRentalIntakeData('rental-registration', data);
    for (const path of ['landlords.0.idType', 'rents.0.startDate', 'rents.0.amount']) expect(issues.some(issue => issue.path === path)).toBe(true);
    expect(() => normalizeRentalIntakeData('rental-registration', { ...data, action: 'arbitrary' })).toThrow('格式');
    expect(() => normalizeRentalIntakeData('rental-registration', { ...data, fields: { ...data.fields, script: 'x' } })).toThrow('未知');
    expect(() => normalizeRentalIntakeData('rental-registration', { ...data, landlords: Array(51).fill(data.landlords[0]) })).toThrow('50条');
    expect(normalizeRentalIntakeData('rental-registration', data).landlords[0].name).toBe('甲');
  });
  it('requires positive area while accepting an explicit zero rent', () => {
    const data = emptyRentalIntakeData('rental-registration'); data.fields.area = '0'; data.fields.monthlyRent = '0'; data.rents[0].amount = '0';
    const issues = validateRentalIntakeData('rental-registration', data);
    expect(issues.some(issue => issue.path === 'fields.area')).toBe(true);
    expect(issues.some(issue => issue.path === 'fields.monthlyRent' || issue.path === 'rents.0.amount')).toBe(false);
  });
});
