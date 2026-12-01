import { runInNewContext } from 'node:vm';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { RentalIntakeSource, rentalIntakeBrowserStep, rentalIntakeSourcePlan, type RentalIntakeSourceInput } from './rental-intake-source';

function input(): RentalIntakeSourceInput {
  const party = { name: '合成申请人', type: '个人', idType: '身份证', idNumber: 'SYNTHETIC-ID', phone: '075500000000', address: '合成通信地址' };
  return { matterId: 'rental-registration', applicantSide: 'tenant', applicantIndex: 0, baseExtra: {}, data: {
    fields: { address: '合成房屋地址', area: '50', use: '住宅', monthlyRent: '1000', allowSublease: 'yes',
      landlordAgentName: '合成委托人甲', landlordAgentId: 'AGENT-A', landlordAgentPhone: '075500000001',
      tenantAgentName: '合成委托人乙', tenantAgentId: 'AGENT-B', tenantAgentPhone: '075500000002',
      landlordSignature: '合成出租人', landlordSignedDate: '2026-12-01', tenantSignature: '合成承租人', tenantSignedDate: '2026-12-01', receiver: '合成收件人', reviewer: '合成复核人' },
    landlords: [{ ...party, name: '合成出租人' }], tenants: [{ ...party }],
    properties: [{ owner: '合成产权人', use: '住宅', documentType: '产权证号', documentNumber: 'SYNTHETIC-PROPERTY', area: '60' }],
    rents: [{ startDate: '2026-12-01', endDate: '2027-12-01', amount: '12000' }],
  } };
}

class FakeInput {
  tagName = 'INPUT'; checked = false; parentElement = null; nextSibling = null; type = 'text'; events = 0;
  constructor(public id: string, public value = '') {}
  getAttribute(name: string) { return name === 'id' ? this.id : null; }
  closest() { return null; }
  click() { this.checked = true; }
  dispatchEvent() { this.events++; return true; }
}
class FakeSelect extends FakeInput {
  override tagName = 'SELECT'; options: Array<{ text: string; value: string }>;
  constructor(id: string, value: string) { super(id, value); this.options = [{ text: value, value }]; }
}
class FakeScope {
  controls: FakeInput[] = []; groups = new Map<string, FakeGroup>(); material: any; button: any; title = '';
  querySelector(selector: string): any {
    if (selector === '#powerBar') return { textContent: this.title };
    if (selector === '#tableBordered') return this.material;
    if (selector.startsWith('input[name=objtype]')) return this.controls.find(control => control.id === (selector.includes('"3"') ? 'companyChoice' : 'personChoice'));
    const id = /\[id="([^"]+)"\]|^#(.+)$/.exec(selector);
    return id ? this.controls.find(control => control.id === (id[1] || id[2])) || this.groups.get(id[1] || id[2]) || null : null;
  }
  querySelectorAll(selector: string): any[] {
    if (selector === 'input,select,textarea') return [...this.controls, ...[...this.groups.values()].flatMap(group => group.rows.flatMap(row => row.controls))];
    if (selector === '#buttons button,#buttons a') return this.button ? [this.button] : [];
    if (selector.startsWith('input:not')) return this.controls.filter(control => control.type === 'text' && control.tagName === 'INPUT');
    return [];
  }
}
class FakeGroup extends FakeScope {
  rows: FakeScope[] = []; addButton: any;
  override querySelectorAll(selector: string): any[] {
    if (selector === 'tbody tr') return this.rows;
    if (selector === 'button,input[type=button]') return [this.addButton];
    return super.querySelectorAll(selector);
  }
}

function browserFixture(request = input()) {
  const plan = rentalIntakeSourcePlan(request), portal = new FakeScope(), doc = new FakeScope(), formDoc = new FakeScope();
  portal.title = '合成当前账号、窗口';
  const topLocation = new URL('http://10.248.79.52/Accept/index');
  const formLocation = new URL('http://10.248.79.52/Accept/cform/view?formId=qz201706151116155239&itemId=7468de57bea44e74912746f8cb99afdf&bsNum=SYNTHETIC-DRAFT&itemName=' + encodeURIComponent('房屋租赁登记备案'));
  const source: any = { document: doc, location: new URL('http://10.248.79.52/Accept/accept/business/accept/add'), itemName: '房屋租赁登记备案',
    itemId: '7468de57bea44e74912746f8cb99afdf', HTMLInputElement: FakeInput, Event: class {}, setTimeout: vi.fn() };
  const form: any = { document: formDoc, location: formLocation, parent: source, frames: [], HTMLInputElement: FakeInput, Event: class {} };
  const root: any = { document: portal, location: topLocation, frames: [source] }; source.parent = root; source.frames = [form];
  doc.controls.push(new FakeInput('userId', 'SYNTHETIC-OWNER'), new FakeInput('busNum', 'SYNTHETIC-DRAFT'), new FakeInput('itemId', source.itemId));
  for (const entry of plan.base) doc.controls.push(new FakeInput(entry.id));
  const personal = new FakeInput('personChoice', '1'); personal.type = 'radio'; personal.checked = true;
  const company = new FakeInput('companyChoice', '3'); company.type = 'radio';
  const idtype = new FakeInput('idtype10', '10'); idtype.type = 'radio';
  doc.controls.push(personal, company, idtype);
  const makeControl = (entry: typeof plan.form[number]) => {
    if (!entry.choice) return new FakeInput(entry.id);
    if (entry.id === 'ShiFuTongYiZhuanZu') { const radio = new FakeInput(entry.id, entry.value); radio.type = 'radio'; return radio; }
    return new FakeSelect(entry.id, entry.value);
  };
  for (const entry of plan.form) formDoc.controls.push(makeControl(entry));
  for (const groupPlan of plan.groups) {
    const group = new FakeGroup();
    const row = () => { const result = new FakeScope(); result.controls = groupPlan.rows[Math.min(group.rows.length, groupPlan.rows.length - 1)].map(makeControl); return result; };
    group.rows.push(row());
    group.addButton = { textContent: '增加', click: () => { group.rows.push(row()); } };
    formDoc.groups.set(groupPlan.id, group);
  }
  let materialComplete = true, submitMethod = 'saveAcceptBusi', submitResponse: any = { code: '200', receiveNumber: 'SYNTHETIC-RECEIVE', bsNum: 'SYNTHETIC-DRAFT' };
  let writes = 0;
  doc.material = { querySelectorAll: () => [{ textContent: '必填 申请表', querySelectorAll: () => [{ textContent: '1' }, { textContent: '必填 申请表' }], querySelector: () => materialComplete ? {} : null }] };
  source.Power = { command: function () { return { execute: () => submitResponse }; } };
  doc.button = { textContent: '受理', disabled: false, getAttribute: () => 'javascript:printMaterial_accept()', click: () => {
    writes++; const command = new source.Power.command('accept/business/accept', 'post'); command.execute(submitMethod);
  } };
  const call = (mode: string, extra: Record<string, unknown> = {}) => runInNewContext(`(${rentalIntakeBrowserStep.toString()})(args)`, {
    window: root, location: topLocation, document: portal, URL, args: { mode, plan, ...extra },
  });
  return { call, root, doc, formDoc, source, form, plan, writes: () => writes,
    setMaterials: (value: boolean) => { materialComplete = value; },
    setResponse: (method: string, response = submitResponse) => { submitMethod = method; submitResponse = response; } };
}

describe('one-window rental source DOM adapter', () => {
  it('fills scoped repeat rows with native add actions while preserving full identifiers', () => {
    const request = input(); request.data.landlords.push({ ...request.data.landlords[0], name: '第二位出租人', idNumber: '000000000000000001' });
    const f = browserFixture(request), observed = f.call('inspect'); expect(observed.missingFields).toEqual([]);
    const filled = f.call('fill', { expectedBinding: observed.binding }); expect(filled.missingFields).toEqual([]);
    expect(f.doc.querySelector('#idcardNo').value).toBe('SYNTHETIC-ID');
    const rows = f.formDoc.groups.get('ChuZuFangXinXi611')!.rows;
    expect(rows).toHaveLength(2); expect(rows[1].querySelector('#ZhengJianHaoMa').value).toBe('000000000000000001');
    expect(f.call('verify', { expectedBinding: observed.binding }).missingFields).toEqual([]); expect(f.writes()).toBe(0);
  });
  it('does not overwrite an existing conflicting party or partially fill other fields', () => {
    const f = browserFixture(); f.doc.querySelector('#name').value = '原有其他申请人';
    const result = f.call('fill'); expect(result.missingFields.join()).toContain('已有不同内容');
    expect(f.doc.querySelector('#idcardNo').value).toBe(''); expect(f.formDoc.querySelector('#HeTongDiZhi').value).toBe('');
  });
  it('binds every mutation to the same account, draft and exact observed form version', () => {
    const f = browserFixture(), state = f.call('inspect'); f.doc.querySelector('#userId').value = 'OTHER-ACCOUNT';
    expect(f.call('fill', { expectedBinding: state.binding }).error).toContain('已变化');
    expect(f.doc.querySelector('#name').value).toBe('');
    f.form.location.searchParams.set('formId', 'unreviewed-version'); expect(f.call('inspect').error).toContain('版本已变化');
  });
  it('refuses ambiguous frames and the wrong business instead of navigating or creating a draft', () => {
    const f = browserFixture(); f.root.frames.push(f.source); expect(f.call('inspect').error).toContain('唯一');
    f.root.frames.pop(); f.source.itemName = '其他业务'; expect(f.call('inspect').error).toContain('不一致'); expect(f.writes()).toBe(0);
  });
  it('requires real source material confirmation before a submission click', () => {
    const f = browserFixture(); f.call('fill'); f.setMaterials(false);
    const state = f.call('submit', { receiptKey: 'one', nonce: 'nonce' }); expect(state.missingMaterials).toEqual(['申请表']); expect(f.writes()).toBe(0);
  });
  it('captures only an authentic acceptance response and never clicks twice for the same task', () => {
    const f = browserFixture(); const initial = f.call('fill');
    const accepted = f.call('submit', { expectedBinding: initial.binding, receiptKey: 'one', nonce: 'nonce' });
    expect(accepted.receipt).toMatchObject({ state: 'accepted', receiveNumber: 'SYNTHETIC-RECEIVE' }); expect(f.writes()).toBe(1);
    f.call('submit', { receiptKey: 'one', nonce: 'another' }); expect(f.writes()).toBe(1);
    f.root.frames = [];
    expect(f.call('reconcile', { receiptKey: 'one' }).receipt.state).toBe('accepted'); expect(f.writes()).toBe(1);
  });
  it.each(['draft', 'saveReceiveBusi'])('does not misclassify %s responses as acceptance', method => {
    const f = browserFixture(); f.call('fill'); f.setResponse(method);
    expect(f.call('submit', { receiptKey: 'one', nonce: 'nonce' }).receipt.state).toBe('unknown');
  });
  it('does not accept a code-only or unsuccessful response', () => {
    const f = browserFixture(); f.call('fill'); f.setResponse('saveAcceptBusi', { code: '200', id: 'draft-only' });
    expect(f.call('submit', { receiptKey: 'one', nonce: 'nonce' }).receipt.state).toBe('unknown');
  });
  it('cannot capture a successful response for another draft during the wrapper lifetime', () => {
    const f = browserFixture(); f.call('fill');
    f.setResponse('saveAcceptBusi', { code: '200', receiveNumber: 'OTHER-RECEIVE', bsNum: 'OTHER-DRAFT' });
    expect(f.call('submit', { receiptKey: 'one', nonce: 'nonce' }).receipt.state).toBe('unknown');
    expect(f.call('reconcile', { receiptKey: 'one' }).receipt.receiveNumber).toBeUndefined();
  });
  it('rechecks form values atomically in the submit step after earlier verification', () => {
    const f = browserFixture(); const state = f.call('fill'); expect(f.call('verify').missingFields).toEqual([]);
    f.doc.querySelector('#idcardNo').value = '';
    const changed = f.call('submit', { expectedBinding: state.binding, receiptKey: 'one', nonce: 'nonce' });
    expect(changed.missingFields.join()).toContain('已被修改'); expect(f.writes()).toBe(0);
  });
});

describe('rental source main-process boundary', () => {
  const snapshot = (binding = 'OWNER-NOT-EXPOSED') => ({ binding, draftNumber: 'SYNTHETIC-DRAFT', matterName: '房屋租赁登记备案', missingFields: [], missingMaterials: [], warnings: [] });
  const contents = (replies: any[], url = 'http://10.248.79.52/Accept/index') => ({ id: 7, isDestroyed: () => false, getURL: () => url,
    executeJavaScript: vi.fn(async () => replies.shift()) }) as unknown as WebContents;
  it('never executes scripts on another origin or after cancellation', async () => {
    const wrong = contents([], 'http://example.invalid/Accept/index'); await expect(new RentalIntakeSource(() => wrong).inspect(input())).rejects.toThrow('不是可用');
    expect(wrong.executeJavaScript).not.toHaveBeenCalled();
    const cancelled = contents([]), controller = new AbortController(); controller.abort();
    await expect(new RentalIntakeSource(() => cancelled).inspect(input(), { signal: controller.signal })).rejects.toThrow('取消'); expect(cancelled.executeJavaScript).not.toHaveBeenCalled();
  });
  it('exposes a hash fingerprint and blocks a stale account before filling', async () => {
    const wc = contents([snapshot(), snapshot('OTHER-OWNER')]), adapter = new RentalIntakeSource(() => wc);
    const state = await adapter.inspect(input()); expect(JSON.stringify(state)).not.toContain('OWNER-NOT-EXPOSED'); expect(state.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    await expect(adapter.fill(input(), { expectedFingerprint: state.fingerprint })).rejects.toThrow('已变化'); expect(wc.executeJavaScript).toHaveBeenCalledTimes(2);
  });
  it('does not submit when source verification finds changed values', async () => {
    const wc = contents([snapshot(), snapshot(), { ...snapshot(), missingFields: ['姓名已变化'] }]), adapter = new RentalIntakeSource(() => wc);
    const first = await adapter.inspect(input()); await expect(adapter.submit(input(), { expectedFingerprint: first.fingerprint })).rejects.toThrow('已被修改');
    expect(wc.executeJavaScript).toHaveBeenCalledTimes(3);
  });
  it('keeps draft fingerprints stable across process-local webContents ids', async () => {
    const a = contents([snapshot()]), b = { ...contents([snapshot()]), id: 99 } as WebContents;
    const first = await new RentalIntakeSource(() => a).inspect(input());
    expect((await new RentalIntakeSource(() => b).inspect(input())).fingerprint).toBe(first.fingerprint);
  });
  it('rejects a source tab replacement while a script is running', async () => {
    const first = contents([]), replacement = contents([]); let selected = first;
    vi.mocked(first.executeJavaScript).mockImplementation(async () => { selected = replacement; return snapshot(); });
    await expect(new RentalIntakeSource(() => selected).inspect(input())).rejects.toThrow('已关闭或替换');
  });
});
