import { createHash, randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import type { RentalIntakeData, RentalIntakeMatterId } from '../core/rental-intake/types';

export interface RentalIntakeSourceInput {
  matterId: RentalIntakeMatterId; data: RentalIntakeData;
  applicantSide: 'landlord' | 'tenant'; applicantIndex: number; baseExtra?: Record<string, string>;
}
export interface RentalIntakeSourceOptions { expectedFingerprint?: string; signal?: AbortSignal }
export interface RentalIntakeSourceState {
  fingerprint: string; draftNumber: string; matterName: string;
  missingFields: string[]; missingMaterials: string[]; warnings: string[]; canSubmit: boolean;
}
export interface RentalIntakeSourceResult {
  state: 'accepted' | 'unknown' | 'needs-materials'; receiveNumber?: string; message: string; source: RentalIntakeSourceState;
}

interface Control { id: string; label: string; value: string; choice?: boolean; fallbackLabel?: string }
interface Group { id: string; label: string; rows: Control[][] }
interface SourcePlan { matterId: RentalIntakeMatterId; form: Control[]; groups: Group[]; base: Control[]; company: boolean; idType: string }
interface Receipt { state: 'accepted' | 'unknown'; receiveNumber?: string; message: string }
interface Snapshot { binding: string; draftNumber: string; matterName: string; missingFields: string[]; missingMaterials: string[]; warnings: string[]; receipt?: Receipt }
interface BrowserInput { mode: 'inspect' | 'fill' | 'verify' | 'submit' | 'reconcile'; plan: SourcePlan; expectedBinding?: string; receiptKey?: string; nonce?: string }

const ORIGIN = 'http://10.248.79.52';
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/** The only executable selectors are compiled here, never supplied by renderer input. */
export function rentalIntakeSourcePlan(input: RentalIntakeSourceInput): SourcePlan {
  if (!input || !['rental-registration', 'rental-sublease'].includes(input.matterId)
    || !['landlord', 'tenant'].includes(input.applicantSide) || !Number.isSafeInteger(input.applicantIndex) || input.applicantIndex < 0) {
    throw new Error('受理任务的申请主体无效');
  }
  const data = input.data, fields = data.fields;
  const party = (input.applicantSide === 'landlord' ? data.landlords : data.tenants)[input.applicantIndex];
  if (!party) throw new Error('受理任务的申请主体不存在');
  const control = (id: string, label: string, value: unknown, choice = false, fallbackLabel?: string): Control => ({ id, label, value: text(value), choice, fallbackLabel });
  const company = party.type === '单位';
  if (!company && party.type !== '个人') throw new Error('请选择申请主体的个人或单位类型');
  const base = company
    ? [control('roleOrgName', '申请单位名称', party.name), control('orgCode', '申请单位证照号码', party.idNumber),
      ...['legalPerson', 'certificateNo', 'handlerName', 'handlerPhone', 'handlerID'].map((key, index) => control(key,
        ['法定代表人', '法定代表人证件号码', '办理人', '办理人联系电话', '办理人证件号码'][index], input.baseExtra?.[key]))]
    : [control('name', '申请人姓名', party.name), control('idcardNo', '申请人证件号码', party.idNumber),
      control('linkPhone', '申请人联系电话', party.phone), control('linkAddress', '申请人联系地址', party.address)];
  const form = [control('HeTongDiZhi', '出租房屋坐落地址', fields.address), control('ChuZuMianJi', '租赁面积', fields.area),
    control('ChuZuYongTu', '出租用途', fields.use), control('HeTongYueZuJin', '月租金', fields.monthlyRent),
    control('ChuZuWeiTuoRenXingMing', '出租受委托人姓名', fields.landlordAgentName),
    control('ChuZuWeiTuoRenShenFenZheng', '出租受托人证件及号码', fields.landlordAgentId),
    control('ChuZuWeiTuoRenDianHua', '出租受委托人电话', fields.landlordAgentPhone),
    control('ChengZuWeiTuoRenXingMing', '承租受委托人姓名', fields.tenantAgentName),
    control('ChengZuWeiTuoRenShenFenZheng', '承租受托人证件及号码', fields.tenantAgentId),
    control('ChengZuWeiTuoRenDianHua', '承租受委托人电话', fields.tenantAgentPhone),
    control('ChuZuRenQianZhang', '出租人签章文字', fields.landlordSignature),
    control('ChengZuRenQianZhang', '承租人签章文字', fields.tenantSignature),
    control('ShouJianRen', '收件人', fields.receiver), control('FuHeRen', '复核人', fields.reviewer)];
  if (input.matterId === 'rental-registration') form.push(control('ShiFuTongYiZhuanZu', '是否同意转租',
    fields.allowSublease === 'yes' ? '是' : fields.allowSublease === 'no' ? '否' : '', true));
  else form.push(control('', '原房屋租赁登记备案号', fields.originalRegistrationNumber, false, '原房屋租赁登记备案号'));
  const partyRows = (rows: Record<string, string>[], suffix: string) => rows.map(row => [control('XingMing' + suffix, '姓名', row.name),
    control('LeiXing' + suffix, '类型', row.type, true), control('ZhengJianLeiXing' + suffix, '证件类型', row.idType, true),
    control('ZhengJianHaoMa' + suffix, '证件号码', row.idNumber), control('LianXiDianHua' + suffix, '联系电话', row.phone), control('DiZhi' + suffix, '通信地址', row.address)]);
  const groups: Group[] = [
    { id: 'ChuZuFangXinXi611', label: '出租方信息', rows: partyRows(data.landlords, '') },
    { id: 'ChengZuFangXinXi612', label: '承租方信息', rows: partyRows(data.tenants, '1') },
    { id: 'HeTongZuJinMingXiXinXi614', label: '合同租金明细信息', rows: data.rents.map(row => [
      control('KaiShiShiJian', '开始时间', row.startDate), control('JieZhiShiJian', '截止时间', row.endDate), control('HeTongZuJin', '合同租金', row.amount)]) },
  ];
  if (input.matterId === 'rental-registration') groups.push({ id: 'HeTongChanQuanMingXiXinXi613', label: '合同产权明细信息', rows: data.properties.map(row => [
    control('ChanQuanRenHuoHeFaShiYongRen', '产权人或合法使用人', row.owner), control('ChanQuanShiYongYongTu', '产权使用用途', row.use),
    control('ChanQuanZiLiaoLeiXing', '产权材料名称', row.documentType, true), control('ChanQuanZhengHao', '产权材料号码', row.documentNumber), control('ChanQuanMianJi', '产权建筑面积', row.area)]) });
  if ([...base, ...form, ...groups.flatMap(group => group.rows.flat())].some(field => field.value.length > 2000)
    || groups.some(group => !group.rows.length || group.rows.length > 100)) throw new Error('受理字段超出支持范围');
  return { matterId: input.matterId, form, groups, base, company, idType: text(party.idType) };
}

/** Runs inside the owned original portal. It does not fetch, navigate, save, or submit during inspection/filling. */
export function rentalIntakeBrowserStep(args: BrowserInput): Snapshot | { error: string } {
  try {
    const root = window as any;
    if (location.origin !== 'http://10.248.79.52' || !/^\/Accept\/(?:index|accept\/)/.test(location.pathname)) return { error: '请先打开一窗综合原系统并登录' };
    const receiptStore = root.__dataFusionRentalIntakeV1;
    if (args.mode === 'reconcile' && args.receiptKey && receiptStore?.[args.receiptKey]) {
      const stored = receiptStore[args.receiptKey];
      return { ...stored.snapshot, receipt: stored.receipt };
    }
    const frames: Window[] = [], visit = (frame: Window, depth: number) => {
      if (depth > 6 || frames.length >= 40) return;
      try { if (frame.location.origin !== location.origin) return; frames.push(frame); for (let i = 0; i < frame.frames.length; i++) visit(frame.frames[i], depth + 1); } catch { /* Cross-origin SSO frames are not application targets. */ }
    };
    visit(window, 0);
    const candidates = frames.filter(frame => frame.location.pathname === '/Accept/accept/business/accept/add');
    if (candidates.length !== 1) return { error: '请在一窗原系统打开唯一的对应业务受理表单' };
    const source = candidates[0] as any, doc: Document = source.document;
    const formFrames = frames.filter(frame => frame.location.pathname === '/Accept/cform/view' && frame.parent === source);
    if (formFrames.length !== 1) return { error: '原系统业务表单尚未加载完成，请稍后重试' };
    const formWindow = formFrames[0] as any, formDoc: Document = formWindow.document;
    const getValue = (scope: Document | Element, id: string) => String((scope.querySelector('[id="' + id + '"]') as HTMLInputElement | null)?.value ?? '').trim();
    const url = new URL(source.location.href), formUrl = new URL(formWindow.location.href);
    const matterName = String(source.itemName || formUrl.searchParams.get('itemName') || '').trim();
    const expectedName = args.plan.matterId === 'rental-registration' ? '房屋租赁登记备案' : '房屋租赁转租登记备案';
    if (matterName !== expectedName) return { error: '当前原系统事项与导入的租赁业务不一致，请打开对应受理页' };
    const itemId = String(source.itemId || getValue(doc, 'itemId') || url.searchParams.get('itemId') || '');
    const formId = formUrl.searchParams.get('formId') || '';
    const draftNumber = getValue(doc, 'busNum') || String(source.bsnumTemp || '') || formUrl.searchParams.get('bsNum') || '';
    if (!itemId || !formId || !draftNumber || formUrl.searchParams.get('itemId') !== itemId) return { error: '原系统受理草稿关联信息不完整，请重新打开对应受理页' };
    if (args.plan.matterId === 'rental-registration' && (itemId !== '7468de57bea44e74912746f8cb99afdf' || formId !== 'qz201706151116155239')) return { error: '原系统登记表单版本已变化，请核对后更新字段适配' };
    const ownerParts = ['userId', 'userOrgCode', 'org_code', 'hallCode', 'windowId', 'windowCode'].map(key => getValue(doc, key) || (typeof source[key] === 'string' ? source[key] : ''));
    const ownerLabel = document.querySelector('#powerBar')?.textContent?.replace(/\s+/g, ' ').trim() || '';
    if (!ownerParts[0] || !ownerLabel) return { error: '无法核实当前原系统账号和窗口，请重新登录后重试' };
    const binding = JSON.stringify([itemId, formId, draftNumber, ...ownerParts, ownerLabel]);
    if (args.expectedBinding && args.expectedBinding !== binding) return { error: '原系统账号、窗口或受理草稿已变化，请重新核对任务' };
    const normalize = (value: string) => value.replace(/[\s*：:]/g, '').replace(/公民身份证|居民身份证/g, '身份证').replace(/统一社会信用代码/g, '社会信用代码').replace(/^法人$|^企业$/, '单位');
    const elements = (scope: Document | Element, field: Control): Array<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement> => {
      if (field.id) return Array.from(scope.querySelectorAll('input,select,textarea')).filter(node => node.id === field.id || node.getAttribute('cf_modelitemname') === field.id) as any;
      if (!field.fallbackLabel) return [];
      const cells = Array.from(scope.querySelectorAll('td,th')).filter(cell => normalize(cell.textContent || '') === normalize(field.fallbackLabel!));
      if (cells.length !== 1) return [];
      const next = cells[0].nextElementSibling;
      return next ? Array.from(next.querySelectorAll('input:not([type=hidden]),select,textarea')) as any : [];
    };
    const choice = (nodes: Array<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>, field: Control) => {
      if (nodes.length === 1 && nodes[0].tagName === 'SELECT') {
        const options = Array.from((nodes[0] as HTMLSelectElement).options).filter(option => normalize(option.text) === normalize(field.value));
        return options.length === 1 ? { node: nodes[0], value: options[0].value } : undefined;
      }
      const options = nodes.filter(node => node instanceof formWindow.HTMLInputElement && node.type === 'radio').filter(node => {
        const input = node as HTMLInputElement;
        const label = input.closest('label')?.textContent || input.nextSibling?.textContent || '';
        const parentText = input.parentElement?.textContent || '';
        return normalize(input.value) === normalize(field.value) || normalize(label) === normalize(field.value)
          || parentText.length < 16 && normalize(parentText) === normalize(field.value);
      });
      return options.length === 1 ? { node: options[0], value: (options[0] as HTMLInputElement).value } : undefined;
    };
    const missingFields: string[] = [], assignments: Array<{ node: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement; value: string; label: string; win: any }> = [];
    const inspectField = (scope: Document | Element, field: Control, win: any, context = '', allowDefault = false) => {
      const label = context + field.label, nodes = elements(scope, field);
      if (!field.value) { missingFields.push(label + '未填写'); return; }
      const selected = field.choice ? choice(nodes, field) : nodes.length === 1 ? { node: nodes[0], value: field.value } : undefined;
      if (!selected) { missingFields.push(label + '无法对应原系统字段或选项'); return; }
      const current = selected.node instanceof win.HTMLInputElement && selected.node.type === 'radio'
        ? ((selected.node as HTMLInputElement).checked ? selected.value : '') : String(selected.node.value || '').trim();
      if (!allowDefault && current && current !== selected.value) { missingFields.push(label + '在原系统已有不同内容，请核对'); return; }
      if ((args.mode === 'verify' || args.mode === 'submit') && current !== selected.value) { missingFields.push(label + '尚未填写或已被修改'); return; }
      assignments.push({ ...selected, label, win });
    };
    const baseEmpty = !(getValue(doc, 'name') || getValue(doc, 'idcardNo') || getValue(doc, 'roleOrgName') || getValue(doc, 'orgCode'));
    for (const field of args.plan.base) inspectField(doc, field, source);
    for (const field of args.plan.form) inspectField(formDoc, field, formWindow, '', field.choice && baseEmpty);
    const groupNodes: Array<{ plan: Group; node: Element; rows: Element[] }> = [];
    for (const group of args.plan.groups) {
      let node = formDoc.querySelector('[id="' + group.id + '"]');
      if (!node && args.plan.matterId === 'rental-sublease') {
        const titleCells = Array.from(formDoc.querySelectorAll('td,th')).filter(cell => normalize(cell.textContent || '') === normalize(group.label));
        if (titleCells.length === 1) node = titleCells[0].closest('tr')?.nextElementSibling?.querySelector('.cfDynRow,.cfDynTable,table') || null;
      }
      if (!node) { missingFields.push(group.label + '尚未适配当前表单'); continue; }
      const rows = Array.from(node.querySelectorAll('tbody tr')).filter(row => elements(row, group.rows[0][0]).length > 0);
      if (!rows.length || rows.length > group.rows.length) { missingFields.push(group.label + '行数与文档不一致，请核对原表单'); continue; }
      rows.forEach((row, index) => {
        const empty = !Array.from(row.querySelectorAll('input:not([type=radio]):not([type=checkbox]):not([type=hidden]):not([type=button]),textarea')).some(input => String((input as HTMLInputElement).value || '').trim());
        group.rows[index].forEach(field => inspectField(row, field, formWindow, group.label + '第' + (index + 1) + '行：', field.choice && empty));
      });
      if (rows.length < group.rows.length && !Array.from(node.querySelectorAll('button,input[type=button]')).some(button => normalize(button.textContent || (button as HTMLInputElement).value || '') === '增加')) missingFields.push(group.label + '不能增加明细行');
      groupNodes.push({ plan: group, node, rows });
    }
    const materials: string[] = [];
    const materialTable = doc.querySelector('#tableBordered');
    if (!materialTable) materials.push('原系统材料清单尚未加载');
    else for (const row of Array.from(materialTable.querySelectorAll('tr'))) {
      const cells = Array.from(row.querySelectorAll('td'));
      if (!cells.length || !/必填/.test(cells[1]?.textContent || '')) continue;
      if (!row.querySelector('input[type=checkbox]:checked') && !/已上传|已收取/.test(row.textContent || '')) materials.push((cells[1].textContent || '').replace(/必填|样表/g, '').replace(/\s+/g, ' ').trim().slice(0, 120));
    }
    const snapshot: Snapshot = { binding, draftNumber, matterName, missingFields, missingMaterials: materials,
      warnings: ['签章文字仅作为表单文字录入，不替代原件签章；文档签署日期保留在本地核对记录。'] };
    if (args.mode === 'fill' && !missingFields.length) {
      const set = (item: typeof assignments[number]) => {
        const { node, value, win } = item;
        if (node instanceof win.HTMLInputElement && node.type === 'radio') {
          if (typeof win.jQuery?.fn?.iCheck === 'function') win.jQuery(node).iCheck('check'); else node.click();
        } else node.value = value;
        node.dispatchEvent(new win.Event('input', { bubbles: true })); node.dispatchEvent(new win.Event('change', { bubbles: true }));
      };
      const serviceChoice = doc.querySelector('input[name=objtype][value="' + (args.plan.company ? '3' : '1') + '"]') as HTMLInputElement | null;
      if (!serviceChoice) return { error: '原系统服务对象选项无法识别' };
      if (!serviceChoice.checked && !baseEmpty) return { error: '原系统已有其他申请主体，请核对后再填写' };
      if (!serviceChoice.checked) set({ node: serviceChoice, value: serviceChoice.value, label: '服务对象', win: source });
      // Identity type selection uses visible source option labels, never guessed numeric codes.
      const isIdentity = normalize(args.plan.idType) === '身份证', isCredit = normalize(args.plan.idType) === '社会信用代码';
      const primary = doc.querySelector('#' + (args.plan.company ? 'companyLicense1' : 'idtype10')) as HTMLInputElement | null;
      const other = doc.querySelector('#' + (args.plan.company ? 'otherCompany' : 'idtypeOther')) as HTMLInputElement | null;
      if (args.plan.company ? isCredit : isIdentity) { if (!primary) return { error: '原系统申请人证件类型无法识别' }; set({ node: primary, value: primary.value, label: '证件类型', win: source }); }
      else {
        const selector = args.plan.company ? 'otherCompanySel' : 'otheridentityType';
        const selected = choice(elements(doc, { id: selector, label: '', value: args.plan.idType }), { id: selector, label: '', value: args.plan.idType });
        if (!other || !selected) return { error: '原系统申请人证件类型与文档不对应，请手工核对' };
        set({ node: other, value: other.value, label: '证件类型', win: source }); set({ ...selected, label: '证件类型', win: source });
      }
      for (const item of assignments) set(item);
      for (const group of groupNodes) {
        while (group.rows.length < group.plan.rows.length) {
          const button = Array.from(group.node.querySelectorAll('button,input[type=button]')).find(node => normalize(node.textContent || (node as HTMLInputElement).value || '') === '增加') as HTMLElement;
          const previous = group.rows.length; button.click();
          group.rows = Array.from(group.node.querySelectorAll('tbody tr')).filter(row => elements(row, group.plan.rows[0][0]).length > 0);
          if (group.rows.length !== previous + 1) return { error: '原系统新增明细行未完成，请核对表单后继续' };
          const rowAssignments: typeof assignments = [];
          const before = assignments.length;
          for (const field of group.plan.rows[group.rows.length - 1]) inspectField(group.rows[group.rows.length - 1], field, formWindow, group.plan.label + '：', true);
          rowAssignments.push(...assignments.splice(before));
          if (missingFields.length) return snapshot;
          for (const item of rowAssignments) set(item);
        }
      }
    }
    if (args.mode !== 'submit') return snapshot;
    if (missingFields.length) return snapshot;
    if (materials.length) return snapshot;
    if (!args.receiptKey || !args.nonce) return { error: '受理提交上下文不完整' };
    const store = root.__dataFusionRentalIntakeV1 ||= Object.create(null);
    if (store[args.receiptKey]) return { ...snapshot, receipt: store[args.receiptKey].receipt };
    const buttons = Array.from(doc.querySelectorAll('#buttons button,#buttons a')).filter(node => normalize(node.textContent || '') === '受理');
    if (buttons.length !== 1 || (buttons[0] as HTMLButtonElement).disabled || buttons[0].getAttribute('onclick')?.replace(/^javascript:/, '').trim() !== 'printMaterial_accept()') return { error: '原系统受理按钮版本已变化，请核对后更新适配' };
    if (typeof source.Power?.command !== 'function') return { error: '原系统受理组件尚未就绪' };
    const record: { nonce: string; snapshot: Snapshot; receipt: Receipt } = { nonce: args.nonce, snapshot, receipt: { state: 'unknown', message: '已启动原站受理流程，等待明确受理结果；请勿重复提交。' } };
    store[args.receiptKey] = record;
    const original = source.Power.command;
    const wrapped = function (this: unknown, ...ctor: any[]) {
      const command: any = Reflect.construct(original, ctor);
      const execute = command.execute;
      if (String(ctor[0]).replace(/^\/+|\/+$/g, '') === 'accept/business/accept' && typeof execute === 'function') {
        command.execute = function (method: string, ...rest: any[]) {
          const result = execute.call(this, method, ...rest);
          // Draft/saveReceiveBusi responses are explicitly not proof of acceptance.
          if (method === 'saveAcceptBusi' && String(result?.code) === '200' && typeof result.receiveNumber === 'string'
            && /^[A-Za-z0-9_\-]{4,100}$/.test(result.receiveNumber) && result.bsNum === snapshot.draftNumber) {
            record.receipt = { state: 'accepted', receiveNumber: result.receiveNumber, message: '原系统已返回受理成功编号' };
          }
          return result;
        };
      }
      return command;
    };
    wrapped.prototype = original.prototype;
    Object.setPrototypeOf(wrapped, original);
    source.Power.command = wrapped;
    source.setTimeout(() => { if (source.Power.command === wrapped) source.Power.command = original; }, 60_000);
    (buttons[0] as HTMLElement).click();
    return { ...snapshot, receipt: record.receipt };
  } catch { return { error: '原系统表单检查未完成，请在原系统核对当前页面后重试' }; }
}

export class RentalIntakeSource {
  private readonly snapshots = new Map<string, { snapshot: Snapshot; contentsId: number }>();
  constructor(private readonly getContents: () => WebContents | undefined) {}

  private contents(): WebContents {
    const contents = this.getContents();
    if (!contents || contents.isDestroyed()) throw new Error('请先在助手中打开一窗综合原系统');
    const url = new URL(contents.getURL());
    if (url.origin !== ORIGIN || !url.pathname.startsWith('/Accept/')) throw new Error('一窗原系统当前页面不是可用的受理页面');
    return contents;
  }
  private async run(args: BrowserInput, signal?: AbortSignal): Promise<{ snapshot: Snapshot; contents: WebContents }> {
    if (signal?.aborted) throw new Error('任务已取消');
    const contents = this.contents();
    const literal = JSON.stringify(args).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
    const result = await contents.executeJavaScript(`(${rentalIntakeBrowserStep.toString()})(${literal})`);
    if (contents.isDestroyed() || this.getContents() !== contents) throw new Error('原系统标签页已关闭或替换，请重新核对受理结果');
    if (result?.error) throw new Error(String(result.error));
    if (!result || typeof result.binding !== 'string' || !Array.isArray(result.missingFields) || !Array.isArray(result.missingMaterials)) throw new Error('原系统表单返回结果无法识别');
    return { snapshot: result as Snapshot, contents };
  }
  private describe(snapshot: Snapshot, contentsId: number): RentalIntakeSourceState {
    // The source draft/account/window identity survives an app restart; renderer IDs do not.
    const fingerprint = createHash('sha256').update(snapshot.binding).digest('hex');
    this.snapshots.set(fingerprint, { snapshot, contentsId });
    if (this.snapshots.size > 100) this.snapshots.delete(this.snapshots.keys().next().value!);
    return { fingerprint, draftNumber: snapshot.draftNumber, matterName: snapshot.matterName, missingFields: snapshot.missingFields,
      missingMaterials: snapshot.missingMaterials, warnings: snapshot.warnings, canSubmit: !snapshot.missingFields.length && !snapshot.missingMaterials.length };
  }
  async inspect(input: RentalIntakeSourceInput, options: RentalIntakeSourceOptions = {}): Promise<RentalIntakeSourceState> {
    const { snapshot, contents } = await this.run({ mode: 'inspect', plan: rentalIntakeSourcePlan(input) }, options.signal);
    const state = this.describe(snapshot, contents.id);
    if (options.expectedFingerprint && state.fingerprint !== options.expectedFingerprint) throw new Error('原系统账号、窗口或受理草稿已变化，请重新核对任务');
    return state;
  }
  async fill(input: RentalIntakeSourceInput, options: RentalIntakeSourceOptions = {}): Promise<RentalIntakeSourceState> {
    const state = await this.inspect(input, options), binding = this.snapshots.get(state.fingerprint)!;
    const plan = rentalIntakeSourcePlan(input);
    const filled = await this.run({ mode: 'fill', plan, expectedBinding: binding.snapshot.binding }, options.signal);
    if (filled.snapshot.missingFields.length) return this.describe(filled.snapshot, filled.contents.id);
    // Source change handlers can replace dependent fields. Verify their actual final values before the service records a write intent.
    const verified = await this.run({ mode: 'verify', plan, expectedBinding: binding.snapshot.binding }, options.signal);
    return this.describe(verified.snapshot, verified.contents.id);
  }
  async submit(input: RentalIntakeSourceInput, options: RentalIntakeSourceOptions & { expectedFingerprint: string }): Promise<RentalIntakeSourceResult> {
    const state = await this.inspect(input, options), binding = this.snapshots.get(state.fingerprint)!;
    const verified = await this.run({ mode: 'verify', plan: rentalIntakeSourcePlan(input), expectedBinding: binding.snapshot.binding }, options.signal);
    const source = this.describe(verified.snapshot, verified.contents.id);
    if (source.missingFields.length) throw new Error('原系统字段尚未填齐或已被修改，请核对后继续');
    if (source.missingMaterials.length) return { state: 'needs-materials', message: '请在原系统补齐并确认材料后继续受理', source };
    const submitted = await this.run({ mode: 'submit', plan: rentalIntakeSourcePlan(input), expectedBinding: binding.snapshot.binding,
      receiptKey: source.fingerprint, nonce: randomUUID() }, options.signal);
    return this.result(submitted.snapshot, this.describe(submitted.snapshot, submitted.contents.id));
  }
  async reconcile(input: RentalIntakeSourceInput, options: RentalIntakeSourceOptions & { expectedFingerprint: string }): Promise<RentalIntakeSourceResult> {
    const result = await this.run({ mode: 'reconcile', plan: rentalIntakeSourcePlan(input), receiptKey: options.expectedFingerprint }, options.signal);
    const source = this.describe(result.snapshot, result.contents.id);
    if (source.fingerprint !== options.expectedFingerprint) throw new Error('当前页面与原受理任务不一致，请核对原系统受理记录');
    return this.result(result.snapshot, source);
  }
  private result(snapshot: Snapshot, source: RentalIntakeSourceState): RentalIntakeSourceResult {
    return { state: snapshot.receipt?.state ?? 'unknown', receiveNumber: snapshot.receipt?.receiveNumber,
      message: snapshot.receipt?.message ?? '尚未获得明确受理结果，请核对原系统办理记录；不会自动重发。', source };
  }
}
