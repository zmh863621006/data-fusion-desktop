import JSZip from 'jszip';
import { load } from 'cheerio/slim';
import { emptyRentalIntakeData, isRentalIntakeMatter, validateRentalIntakeData } from './schema';
import type { ParsedRentalWord, RentalIntakeData, RentalIntakeIssue, RentalIntakeMatterId } from './types';

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_TEXT = 1_000_000;
interface ZipReader {
  on(event: 'data', listener: (chunk: Uint8Array) => void): ZipReader;
  on(event: 'end', listener: () => void): ZipReader;
  on(event: 'error', listener: (error: unknown) => void): ZipReader;
  pause(): ZipReader;
  resume(): ZipReader;
}
const invalid = () => new Error('无法准确读取申请表，请确认文件完整、未加密，并使用填写好的 .doc／.docx');
const checkRange = (data: Buffer, offset: number, size: number) => {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || offset < 0 || size < 0 || offset + size > data.length) throw invalid();
};
const u32 = (data: Buffer, offset: number) => { checkRange(data, offset, 4); return data.readUInt32LE(offset); };

/** A bounded, read-only CFB/Word97 piece-table reader. No Office process, field or macro is executed. */
export function extractLegacyRentalWord(bytes: Buffer): string {
  if (bytes.length < 512 || bytes.subarray(0, 8).toString('hex') !== 'd0cf11e0a1b11ae1') throw invalid();
  const major = bytes.readUInt16LE(26), shift = bytes.readUInt16LE(30);
  if (![3, 4].includes(major) || shift !== (major === 3 ? 9 : 12) || bytes.readUInt16LE(32) !== 6 || bytes.readUInt16LE(28) !== 0xfffe) throw invalid();
  const unit = 2 ** shift, limit = Math.floor(bytes.length / unit) - 1;
  const sector = (sid: number) => { if (sid >= limit) throw invalid(); const offset = (sid + 1) * unit; checkRange(bytes, offset, unit); return bytes.subarray(offset, offset + unit); };
  const fatIds: number[] = [];
  const addFat = (id: number) => { if (id < 0xfffffffa) { if (fatIds.includes(id) || fatIds.length >= limit) throw invalid(); fatIds.push(id); } };
  for (let i = 0; i < 109; i++) addFat(u32(bytes, 76 + 4 * i));
  let next = u32(bytes, 68); const difatCount = u32(bytes, 72), difatSeen = new Set<number>();
  if (difatCount > limit || u32(bytes, 44) > limit) throw invalid();
  for (let n = 0; n < difatCount; n++) {
    if (difatSeen.has(next)) throw invalid(); difatSeen.add(next); const part = sector(next);
    for (let i = 0; i < unit / 4 - 1; i++) addFat(u32(part, i * 4));
    next = u32(part, unit - 4);
  }
  if (fatIds.length !== u32(bytes, 44)) throw invalid();
  const fat = fatIds.flatMap(id => { const part = sector(id); return Array.from({ length: unit / 4 }, (_, i) => u32(part, i * 4)); });
  const chain = (sid: number, table = fat, miniStream?: Buffer): Buffer => {
    const parts: Buffer[] = [], seen = new Set<number>();
    while (sid < 0xfffffffa) {
      if (sid >= table.length || seen.has(sid) || seen.size >= limit * (miniStream ? unit / 64 : 1)) throw invalid();
      seen.add(sid);
      if (miniStream) { checkRange(miniStream, sid * 64, 64); parts.push(miniStream.subarray(sid * 64, (sid + 1) * 64)); }
      else parts.push(sector(sid));
      sid = table[sid];
    }
    if (sid !== 0xfffffffe && parts.length) throw invalid();
    return Buffer.concat(parts);
  };
  const directory = chain(u32(bytes, 48));
  const entries = new Map<string, { type: number; sid: number; size: number }>();
  for (let offset = 0; offset + 128 <= directory.length; offset += 128) {
    const type = directory[offset + 66]; if (!type) continue;
    const length = directory.readUInt16LE(offset + 64);
    if (length < 2 || length > 64 || length % 2) throw invalid();
    const name = directory.subarray(offset, offset + length - 2).toString('utf16le');
    if (/^vba$|^macros$|_vba_project|^project$/i.test(name)) throw new Error('申请表包含宏，请另存为不含宏的 Word 文档后导入');
    const size = major === 3 ? u32(directory, offset + 120) : Number(directory.readBigUInt64LE(offset + 120));
    if (!Number.isSafeInteger(size) || size > MAX_BYTES) throw invalid();
    if (entries.has(name)) throw invalid();
    entries.set(name, { type, sid: u32(directory, offset + 116), size });
  }
  const root = [...entries.values()].find(entry => entry.type === 5); if (!root || u32(bytes, 56) !== 4096) throw invalid();
  const miniStream = root.size ? chain(root.sid).subarray(0, root.size) : Buffer.alloc(0);
  const mfBytes = u32(bytes, 64) ? chain(u32(bytes, 60)) : Buffer.alloc(0);
  const miniFat = Array.from({ length: Math.floor(mfBytes.length / 4) }, (_, i) => u32(mfBytes, i * 4));
  const stream = (name: string) => {
    const entry = entries.get(name); if (!entry || entry.type !== 2) throw invalid();
    const result = entry.size >= 4096 ? chain(entry.sid) : chain(entry.sid, miniFat, miniStream);
    if (result.length < entry.size) throw invalid();
    return result.subarray(0, entry.size);
  };
  const word = stream('WordDocument'); checkRange(word, 0, 426);
  const flags = word.readUInt16LE(10);
  if (flags & 0x8100) throw new Error('申请表已加密，请使用未加密的 Word 文档');
  if (word.readUInt16LE(0) !== 0xa5ec || word.readUInt16LE(2) < 0xc1) throw new Error('暂不支持此旧版 Word 格式，请另存为 .docx 后导入');
  const table = stream(flags & 0x200 ? '1Table' : '0Table');
  const characterCount = u32(word, 76), fc = u32(word, 418), lcb = u32(word, 422);
  if (characterCount > MAX_TEXT || lcb > MAX_TEXT) throw new Error('申请表内容过多，请只保留本次办理的申请表');
  checkRange(table, fc, lcb); const clx = table.subarray(fc, fc + lcb); let offset = 0;
  while (offset < clx.length && clx[offset] === 1) { checkRange(clx, offset, 3); offset += 3 + clx.readUInt16LE(offset + 1); }
  if (clx[offset] !== 2) throw invalid();
  const length = u32(clx, offset + 1); checkRange(clx, offset + 5, length);
  if (length < 16 || (length - 4) % 12) throw invalid();
  const plc = clx.subarray(offset + 5, offset + 5 + length), count = (length - 4) / 12;
  if (count > 20_000 || u32(plc, 0) !== 0) throw invalid();
  const pieces: string[] = [];
  for (let i = 0; i < count; i++) {
    const start = u32(plc, i * 4), end = u32(plc, (i + 1) * 4), packed = u32(plc, (count + 1) * 4 + i * 8 + 2);
    if (end < start || end > MAX_TEXT) throw invalid();
    const compressed = Boolean(packed & 0x40000000), at = (packed & 0x3fffffff) / (compressed ? 2 : 1), bytesCount = (end - start) * (compressed ? 1 : 2);
    checkRange(word, at, bytesCount); const part = word.subarray(at, at + bytesCount);
    if (compressed && part.some(value => value > 127)) throw new Error('旧版 Word 文本编码无法可靠识别，请另存为 .docx 后导入');
    pieces.push(part.toString(compressed ? 'ascii' : 'utf16le'));
  }
  const text = pieces.join(''); if (text.length < characterCount) throw invalid();
  return text.slice(0, characterCount).replace(/\x07/g, '\t').replace(/\r/g, '\n');
}

async function extractDocx(bytes: Buffer): Promise<string> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(bytes); } catch { throw invalid(); }
  const entries = Object.values(zip.files);
  const sizes = entries.map(entry => (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0);
  if (entries.length > 1000 || sizes.some(size => size > 16 * 1024 * 1024) || sizes.reduce((sum, size) => sum + size, 0) > 64 * 1024 * 1024) throw new Error('Word 内容过大，请只保留本次办理的申请表');
  if (entries.some(entry => /vbaProject\.bin$|vbaData\.xml$|^word\/activeX\//i.test(entry.name))) throw new Error('申请表包含宏或活动控件，请另存为不含宏的 Word 文档');
  const document = zip.file('word/document.xml'); if (!document) throw invalid();
  // Enforce an actual output limit as well as ZIP metadata limits, including forged size headers.
  const xmlBytes = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []; let size = 0, settled = false;
    const stream = (document as unknown as { internalStream(type: 'uint8array'): ZipReader }).internalStream('uint8array');
    stream.on('data', chunk => {
      if (settled) return;
      size += chunk.length;
      if (size > 8 * MAX_TEXT) { settled = true; stream.pause(); reject(new Error('Word 正文内容过大，请只保留本次办理的申请表')); return; }
      chunks.push(Buffer.from(chunk));
    }).on('end', () => { if (!settled) { settled = true; resolve(Buffer.concat(chunks)); } })
      .on('error', () => { if (!settled) { settled = true; reject(invalid()); } }).resume();
  });
  const xml = xmlBytes.toString('utf8');
  if (xml.length > 8 * MAX_TEXT || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw invalid();
  const $ = load(xml, { xmlMode: true }); const output: string[] = [];
  const paragraph = (node: unknown): string => {
    const parts: string[] = [];
    $(node as never).find('w\\:t,w\\:tab,w\\:br,w\\:sym').each((_, item) => {
      const tag = item.tagName;
      if (tag === 'w:t') parts.push($(item).text());
      else if (tag === 'w:tab') parts.push('\t');
      else if (tag === 'w:br') parts.push('\n');
      else { const char = $(item).attr('w:char'); if (char && /^[\da-f]{1,4}$/i.test(char)) parts.push(String.fromCharCode(parseInt(char, 16))); }
    });
    return parts.join('');
  };
  $('w\\:body').children().each((_, node) => {
    if (node.tagName === 'w:p') output.push(paragraph(node));
    if (node.tagName === 'w:tbl') $(node).children('w\\:tr').each((_, tr) => {
      const cells: string[] = [];
      $(tr).children('w\\:tc').each((_, tc) => { cells.push($(tc).find('w\\:p').map((_, p) => paragraph(p)).get().join('\n')); });
      output.push(cells.join('\t'));
    });
  });
  const result = output.join('\n'); if (result.length > MAX_TEXT) throw new Error('申请表内容过多');
  return result;
}

const compact = (value: string) => value.replace(/[\s：:（）()㎡²]/g, '').replace(/\u00a0/g, '');
const selected = /[☑☒✓✔√■\uf052\uf0fe]/;
const choices: Array<[RegExp, string, string]> = [
  [/组织机构代码/, '组织机构代码', '单位'], [/社会信用代码/, '统一社会信用代码', '单位'], [/境外企业/, '境外企业', '单位'],
  [/部队企业/, '部队企业', '单位'], [/商业登记证?/, '商业登记证', '单位'], [/公民身份证|身份证/, '身份证', '个人'],
  [/港澳台通行证/, '港澳台通行证', '个人'], [/护照/, '护照', '个人'], [/他国身份证件/, '他国身份证件', '个人'],
];
const knownLabels = [
  '原房屋租赁登记备案号', '出租人', '承租人', '出租方', '承租方', '单位', '个人', '证件号码', '通信地址', '联系电话',
  '产权人或（合法使用人）', '产权人或合法使用人', '产权材料名称及号码', '产权材料名称', '产权材料号码', '产权建筑面积', '产权使用用途',
  '受委托人', '受托人证件及号码', '出租房屋坐落地址', '是否同意转租', '租赁面积', '出租用途', '月租金', '租赁期限',
  '出租人（签章）', '承租人（签章）', '收件人', '复核人', '合同租金', '开始时间', '截止时间',
];
function cleanedValue(value: string): string {
  return value.replace(/[\x00-\x06\x08\x0b\x0c\x0e-\x1f]/g, '').trim().replace(/^[：:]+/, '').trim();
}
function labelMatch(value: string): { label: string; inline: string } | undefined {
  const text = value.trim();
  for (const label of [...knownLabels].sort((a, b) => b.length - a.length)) {
    const normalized = compact(label);
    // Labels may wrap over paragraphs or contain a unit suffix; only anchored labels are accepted.
    let at = 0, result = '';
    while (at < text.length && result.length < normalized.length) { const char = compact(text[at++]); result += char; }
    if (result !== normalized) continue;
    let rest = text.slice(at).replace(/^[）)]/, '').replace(/^\s*[（(]\s*(?:㎡|m[²2]|元)\s*[）)]/i, '').replace(/^[\s：:]+/, '');
    // 完整表名 and ordinary prose containing a label are never values.
    if (rest.includes('登记备案申请表')) continue;
    return { label: normalized, inline: rest.trim() };
  }
}
function dates(value: string): string[] {
  const result: string[] = [];
  for (const match of value.matchAll(/(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})\s*日?/g)) result.push(`${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`);
  return result;
}

/** Field labels and values are parsed as data; uncertain or contradictory cells remain reviewable. */
export function parseRentalApplicationText(raw: string, matterId: RentalIntakeMatterId): ParsedRentalWord {
  if (!isRentalIntakeMatter(matterId) || !raw.trim() || raw.length > MAX_TEXT) throw invalid();
  const text = raw.replace(/\u0013[^\u0014\u0015]*\u0014/g, '').replace(/[\u0013\u0014\u0015]/g, '')
    .replace(/产权人或\s*[（(]\s*合法使用人\s*[）)]/g, '产权人或（合法使用人）').replace(/是否同\s*意转租/g, '是否同意转租');
  const isSublease = /房屋租赁转租登记备案申请表/.test(compact(text));
  const isRegistration = /房屋租赁登记备案申请表/.test(compact(text));
  if (!(isSublease || isRegistration)) throw new Error('未找到房屋租赁登记／转租登记申请表标题，请使用对应申请表');
  if (isSublease !== (matterId === 'rental-sublease') || isSublease && isRegistration) throw new Error('申请表类型与当前业务事项不一致，请选择对应事项');
  const data = emptyRentalIntakeData(matterId), warnings: string[] = [], ambiguous: RentalIntakeIssue[] = [], conflicted = new Set<string>();
  const tokens = text.split(/[\t\n]/).map(value => cleanedValue(value)).filter(Boolean);
  let party: 'landlords' | 'tenants' = 'landlords', agent = false, certificateBranch: '单位' | '个人' | '' = '';
  let partyIndex = 0, propertyIndex = 0;
  const record = () => data[party][partyIndex];
  const set = (target: Record<string, string>, key: string, value: string, path: string, label: string) => {
    if (conflicted.has(path)) return;
    value = cleanedValue(value);
    if (!value || key !== 'type' && knownLabels.some(name => compact(name) === compact(value)) || /^(?:[□☐\s]+|年\s*月\s*日(?:至\s*年\s*月\s*日)?)$/.test(value)) return;
    if (target[key] && target[key] !== value) { target[key] = ''; conflicted.add(path); ambiguous.push({ path, label, message: '识别到多个不同值，请核对后确认' }); return; }
    target[key] = value;
  };
  const putField = (key: string, value: string, label: string) => { if (key in data.fields) set(data.fields, key, value, `fields.${key}`, label); };
  const putParty = (key: string, value: string, label: string) => set(record(), key, value, `${party}.${partyIndex}.${key}`, label);
  const putProperty = (key: string, value: string, label: string) => { if (data.properties.length) set(data.properties[propertyIndex], key, value, `properties.${propertyIndex}.${key}`, label); };
  const following = (index: number, inline: string): string => {
    if (inline) return inline;
    for (let i = index + 1; i < Math.min(tokens.length, index + 8); i++) {
      const value = tokens[i];
      if (labelMatch(value) || /登记备案申请表/.test(value) || /[□☐☑☒]/.test(value)) return '';
      return value;
    }
    return '';
  };
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index], match = labelMatch(token);
    if (match) {
      const { label } = match; let value = following(index, match.inline);
      if (['出租人', '承租人', '出租方', '承租方'].includes(label)) {
        party = label.startsWith('出租') ? 'landlords' : 'tenants';
        const existing = data[party];
        if (existing.some(item => item.name) && value && existing.at(-1)!.name !== value) existing.push(Object.fromEntries(Object.keys(existing[0]).map(key => [key, ''])));
        partyIndex = existing.length - 1; agent = false; certificateBranch = '';
        putParty('name', value, label); continue;
      }
      if (label === '单位' || label === '个人') { certificateBranch = label; if (selected.test(token)) putParty('type', label, '类型'); }
      if (label === '受委托人') { agent = true; putField(`${party === 'landlords' ? 'landlord' : 'tenant'}AgentName`, value, '受委托人'); }
      if (label === '受托人证件及号码') putField(`${party === 'landlords' ? 'landlord' : 'tenant'}AgentId`, value, label);
      if (label === '证件号码') { putParty('idNumber', value, label); if (value && certificateBranch) putParty('type', certificateBranch, '类型'); }
      if (label === '通信地址') { agent = false; putParty('address', value, label); }
      if (label === '联系电话') {
        if (agent) putField(`${party === 'landlords' ? 'landlord' : 'tenant'}AgentPhone`, value, label);
        else putParty('phone', value, label);
      }
      const basic: Record<string, string> = { 原房屋租赁登记备案号: 'originalRegistrationNumber', 出租房屋坐落地址: 'address', 租赁面积: 'area', 出租用途: 'use', 月租金: 'monthlyRent', 收件人: 'receiver', 复核人: 'reviewer' };
      if (basic[label]) putField(basic[label], value.replace(/\s*(?:㎡|元)$/, ''), label);
      if (label === '是否同意转租') {
        if (!value && index + 1 < tokens.length && /[□☐☑☒]/.test(tokens[index + 1])) value = tokens[index + 1];
        const chosen = [...value.matchAll(/([☑☒✓✔√■\uf052\uf0fe])\s*([是否])/g)].map(m => m[2]);
        if (chosen.length === 1) putField('allowSublease', chosen[0] === '是' ? 'yes' : 'no', label);
        else if (/^(是|否)$/.test(value)) putField('allowSublease', value === '是' ? 'yes' : 'no', label);
      }
      const property: Record<string, string> = { 产权人或合法使用人: 'owner', 产权使用用途: 'use', 产权建筑面积: 'area', 产权材料名称: 'documentType', 产权材料号码: 'documentNumber' };
      if (property[label]) putProperty(property[label], value.replace(/\s*㎡$/, ''), label);
      if (label === '产权材料名称及号码' && value) {
        const split = /^(.+?)[：:]\s*(\S.+)$/.exec(value);
        if (split) { putProperty('documentType', split[1], label); putProperty('documentNumber', split[2], label); }
        else { warnings.push('产权材料名称及号码合并填写，需核对并分别补充材料名称和号码。'); }
      }
      if (label === '租赁期限') {
        const values = dates(value); if (values.length === 2) { data.rents[0].startDate = values[0]; data.rents[0].endDate = values[1]; }
      }
      if (label === '开始时间') { const d = dates(value); if (d.length === 1) data.rents[0].startDate = d[0]; }
      if (label === '截止时间') { const d = dates(value); if (d.length === 1) data.rents[0].endDate = d[0]; }
      if (label === '合同租金') set(data.rents[0], 'amount', value, 'rents.0.amount', label);
      if (label === '出租人签章' || label === '承租人签章') {
        const prefix = label.startsWith('出租') ? 'landlord' : 'tenant';
        const d = dates(value); if (d.length === 1) putField(`${prefix}SignedDate`, d[0], label);
        const signature = value.replace(/\d{4}\s*[年./-]\s*\d{1,2}\s*[月./-]\s*\d{1,2}\s*日?/, '').replace(/年\s*月\s*日/, '').trim();
        putField(`${prefix}Signature`, signature, label);
        if (!d.length && index + 2 < tokens.length) { const nextDates = dates(tokens[index + 2]); if (nextDates.length === 1) putField(`${prefix}SignedDate`, nextDates[0], label); }
      }
    }
    // Identity alternatives are mutually exclusive. A printed unchecked list is never a selected type.
    if (selected.test(token)) {
      const selectedOptions = [...token.matchAll(/[☑☒✓✔√■\uf052\uf0fe]\s*([^□☐☑☒✓✔√■\uf052\uf0fe\t\n]+)/g)];
      for (const option of selectedOptions) for (const [pattern, type, category] of choices) if (pattern.test(option[1])) { putParty('idType', type, '证件类型'); putParty('type', category, '类型'); break; }
    }
  }
  // Some filled forms expand the source form into explicit multi-row detail tables.
  // Only tables with complete, literal column headers qualify; prose is not split into guessed people.
  const headerKeys: Record<string, string> = { 姓名: 'name', 姓名单位名称: 'name', '姓名／单位名称': 'name', 类型: 'type', 证件类型: 'idType',
    证件号码: 'idNumber', 联系电话: 'phone', 通信地址: 'address', 产权人或合法使用人: 'owner', 产权使用用途: 'use',
    产权材料名称: 'documentType', 产权材料号码: 'documentNumber', 产权建筑面积: 'area', 开始时间: 'startDate', 开始日期: 'startDate',
    截止时间: 'endDate', 截止日期: 'endDate', 合同租金: 'amount' };
  let tableGroup: 'landlords' | 'tenants' | 'properties' | 'rents' | undefined;
  let header: string[] | undefined;
  const tables: Partial<Record<Exclude<keyof RentalIntakeData, 'fields'>, Record<string, string>[]>> = {};
  for (const line of text.split('\n')) {
    const normalized = compact(line);
    const section: Record<string, typeof tableGroup> = { 出租方信息: 'landlords', 承租方信息: 'tenants', 合同产权明细信息: 'properties', 合同租金明细信息: 'rents' };
    if (section[normalized]) { tableGroup = section[normalized]; header = undefined; continue; }
    if (!tableGroup) continue;
    const cells = line.split('\t').map(cell => cleanedValue(cell));
    const keys = cells.map(cell => headerKeys[compact(cell).replace(/元$/, '')] ?? '');
    const required = tableGroup === 'landlords' || tableGroup === 'tenants' ? ['name', 'idNumber'] : tableGroup === 'properties' ? ['owner', 'documentNumber'] : ['startDate', 'endDate'];
    if (required.every(key => keys.includes(key))) { header = keys; continue; }
    if (!header || cells.length < header.length || !cells.some(Boolean)) continue;
    const entry = Object.fromEntries(header.map((key, i) => [key, cells[i] ?? '']).filter(([key]) => key));
    if (!required.some(key => entry[key])) continue;
    if (tableGroup === 'rents') for (const key of ['startDate', 'endDate']) { const d = dates(entry[key]); entry[key] = d.length === 1 ? d[0] : entry[key]; }
    if (entry.type === '法人') entry.type = '单位';
    if (entry.idType === '公民身份证') entry.idType = '身份证';
    if (entry.idType === '社会信用代码') entry.idType = '统一社会信用代码';
    (tables[tableGroup] ??= []).push(entry);
    if (tables[tableGroup]!.length > 50) throw new Error('每组最多支持50条明细，请拆分申请表');
  }
  for (const group of ['landlords', 'tenants', 'properties', 'rents'] as const) {
    const rows = tables[group];
    if (rows?.length && (group !== 'properties' || matterId === 'rental-registration')) {
      const template = data[group][0];
      data[group] = rows.map(row => Object.fromEntries(Object.keys(template).map(key => [key, row[key] ?? ''])));
    }
  }
  for (const path of conflicted) {
    const parts = path.split('.');
    if (parts[0] === 'fields') data.fields[parts[1]] = '';
    else { const rows = data[parts[0] as Exclude<keyof RentalIntakeData, 'fields'>]; if (rows?.[Number(parts[1])]) rows[Number(parts[1])][parts[2]] = ''; }
  }
  if (conflicted.size) warnings.push('部分字段识别到不同值，已留空，请核对原文后补充。');
  if (!data.rents[0].amount) warnings.push('Word 月租金与原系统合同租金为不同字段，请核对合同租金明细后补充。');
  warnings.push('签章栏只提取可见文字；识别结果不代表已完成签名、盖章或材料收取。');
  return { data, issues: [...validateRentalIntakeData(matterId, data), ...ambiguous], warnings: [...new Set(warnings)] };
}

export async function parseRentalWord(bytes: Buffer, fileName: string, matterId: RentalIntakeMatterId): Promise<ParsedRentalWord> {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES) throw new Error('请选择不超过10MB的 Word 申请表');
  if (!isRentalIntakeMatter(matterId)) throw new Error('房屋受理事项无效');
  const ext = /\.(docx?)$/i.exec(fileName)?.[1].toLowerCase();
  if (!ext) throw new Error('请导入填写好的 .doc／.docx 申请表');
  const text = ext === 'docx' ? await extractDocx(bytes) : extractLegacyRentalWord(bytes);
  return parseRentalApplicationText(text, matterId);
}
