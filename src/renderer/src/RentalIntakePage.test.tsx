import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RentalIntakeApi, RentalIntakeDetail } from '../../core/rental-intake/workflow-types';
import { emptyRentalIntakeData, validateRentalIntakeData } from '../../core/rental-intake/schema';
import { RentalIntakeEditor, RentalIntakeIssueSummary, RentalIntakePage, RentalIntakeSteps, rentalIntakeCanCancel, rentalIntakeCanContinue, rentalIntakeExtraIssues, rentalIntakeIsActive, rentalIntakePhaseLabel } from './RentalIntakePage';

const api = {} as RentalIntakeApi;
const data = emptyRentalIntakeData('rental-registration');

describe('rental intake import and task presentation', () => {
  it('allows Word import before login while withholding task execution', () => {
    const html = renderToStaticMarkup(<RentalIntakePage matterId="rental-registration" sessionStatus="logged-out" onLogin={() => {}} api={api} />);
    expect(html).toContain('房屋租赁登记'); expect(html).toContain('.doc、.docx'); expect(html).toContain('登录一窗综合');
    expect(html).toMatch(/<button[^>]*class="secondary"[^>]*>.*?导入 Word<\/button>/);
    expect(html).toMatch(/<button[^>]*class="primary"[^>]*disabled=""[^>]*>创建并执行受理任务/);
    expect(html).not.toContain('开始数据回流'); expect(html).not.toContain('产权证号');
  });

  it('keeps registration and sublease entries distinct and reuses the workbench layout', () => {
    const html = renderToStaticMarkup(<RentalIntakePage matterId="rental-sublease" sessionStatus="authenticated" onLogin={() => {}} compact onOpenWorkspace={() => {}} api={api} />);
    expect(html).toContain('房屋租赁转租'); expect(html).toContain('rental-intake-compact');
    expect(html).toContain('最近受理任务'); expect(html).toContain('全部任务'); expect(html).toContain('原系统已登录');
    expect(html).not.toContain('登录一窗综合');
  });

  it('immediately describes missing fields and marks their editable inputs invalid', () => {
    const issues = validateRentalIntakeData('rental-registration', data);
    const notice = renderToStaticMarkup(<RentalIntakeIssueSummary issues={issues} />);
    expect(notice).toContain('role="alert"'); expect(notice).toContain(`有 ${issues.length} 项内容需要补充或修正`);
    expect(notice).toContain('出租房屋坐落地址'); expect(notice).toContain('标红字段可在下方直接补填');
    const editor = renderToStaticMarkup(<RentalIntakeEditor matterId="rental-registration" data={data} issues={issues} onChange={() => {}} />);
    expect(editor).toContain('id="rental-intake-rental-registration-fields-address"');
    expect(editor).toContain('aria-invalid="true"'); expect(editor).toContain('合同产权明细'); expect(editor).toContain('合同租金明细');
    expect(editor).toContain('增加一项');
  });

  it('preserves identity text, leading zeroes and encoded input without executing imported content', () => {
    const copy = structuredClone(data);
    copy.landlords[0] = { ...copy.landlords[0], name: '<img src=x onerror=alert(1)>', type: '个人', idType: '身份证', idNumber: '001234567890123456' };
    const html = renderToStaticMarkup(<RentalIntakeEditor matterId="rental-registration" data={copy} issues={[]} onChange={() => {}} />);
    expect(html).toContain('value="001234567890123456"'); expect(html).toContain('&lt;img'); expect(html).not.toContain('<img');
    expect(html).not.toContain('type="number"');
    const notice = renderToStaticMarkup(<RentalIntakeIssueSummary issues={[{ path: 'fields.address', label: '<script>field</script>', message: '<img src=x>' }]} />);
    expect(notice).toContain('&lt;script&gt;'); expect(notice).not.toContain('<script>');
  });

  it('does not require registration-only fields in the sublease editor', () => {
    const copy = emptyRentalIntakeData('rental-sublease');
    const html = renderToStaticMarkup(<RentalIntakeEditor matterId="rental-sublease" data={copy} issues={validateRentalIntakeData('rental-sublease', copy)} onChange={() => {}} />);
    expect(html).toContain('原房屋租赁登记备案号'); expect(html).not.toContain('是否同意转租'); expect(html).not.toContain('合同产权明细');
  });

  it('requires an explicit applicant and validates all corporate basic fields', () => {
    const copy = structuredClone(data);
    expect(rentalIntakeExtraIssues(copy, '', 0, {})).toEqual([{ path: 'applicantSide', label: '本次申请主体', message: '请选择本次申请主体' }]);
    expect(rentalIntakeExtraIssues(copy, 'tenant', 20, {})).toHaveLength(1);
    copy.tenants[0].type = '单位';
    const missing = rentalIntakeExtraIssues(copy, 'tenant', 0, {});
    expect(missing.map(issue => issue.path)).toEqual(['baseExtra.legalPerson', 'baseExtra.certificateNo', 'baseExtra.handlerName', 'baseExtra.handlerPhone', 'baseExtra.handlerID']);
    expect(rentalIntakeExtraIssues(copy, 'tenant', 0, { legalPerson: '测试法人', certificateNo: '001', handlerName: '办理人', handlerPhone: '13800138000', handlerID: '002' })).toEqual([]);
    copy.tenants[0].type = '个人'; expect(rentalIntakeExtraIssues(copy, 'tenant', 0, {})).toEqual([]);
  });

  it('limits uncertain submissions to result reconciliation and completed tasks to viewing', () => {
    expect(rentalIntakePhaseLabel('unknown')).toBe('受理结果待核对');
    for (const phase of ['unknown', 'accepted', 'cancelled'] as const) {
      expect(rentalIntakeCanContinue({ phase })).toBe(false); expect(rentalIntakeCanCancel({ phase })).toBe(false); expect(rentalIntakeIsActive({ phase })).toBe(false);
    }
    expect(rentalIntakeIsActive({ phase: 'running' })).toBe(true); expect(rentalIntakeCanCancel({ phase: 'running' })).toBe(false);
    expect(rentalIntakeCanContinue({ phase: 'waiting-login' })).toBe(true); expect(rentalIntakeCanCancel({ phase: 'queued' })).toBe(true);
  });

  it('renders actual step states and safely displays source diagnostic messages', () => {
    const detail: RentalIntakeDetail = { job: { id: 'test', matterId: 'rental-registration', fileName: '测试.docx', applicant: '测试', address: '测试地址', phase: 'unknown', receiveNumber: null, error: null, createdAt: 1, updatedAt: 1 }, data,
      steps: [{ key: 'fill', label: '填写申请表', state: 'done', message: '已填写' }, { key: 'submit', label: '提交受理', state: 'failed', message: '<script>not executed</script>' }] };
    const html = renderToStaticMarkup(<RentalIntakeSteps detail={detail} />);
    expect(html).toContain('rental-step-done'); expect(html).toContain('rental-step-failed'); expect(html).toContain('&lt;script&gt;not executed'); expect(html).not.toContain('<script>');
  });
});
