import { expect, it, vi } from 'vitest';
import { enrichHrssEmploymentRecord, HRSS_EMPLOYMENT_HANDLING_PATH } from './employment-handling';

const raw = { cde810: 'CASE-1', cdc151: 'APPLICATION-NUMBER-IS-NOT-THE-JOIN-ID' };
const event = (index = 1) => ({ cde804Name: '初审', cde805Name: '通过', aae203: `合成意见${index}`, cde806Name: '窗口人员全名', cde807Name: '街道审核机构', cde808: '2026-12-01T10:20:30', bdz430Name: '核验通过', bdz431: '合成核验说明', token: 'excluded-secret' });

it('uses the source readonly audit endpoint and association id while retaining original fields', async () => {
  expect(HRSS_EMPLOYMENT_HANDLING_PATH).toBe('/employment/main/rest/e/v1/jyyz/jyknry/audit/page');
  const requestEmploymentHandlingRecords = vi.fn(async () => ({ total: 1, rows: [event()] }));
  const result = await enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords }, raw);
  expect(requestEmploymentHandlingRecords).toHaveBeenCalledWith({ current: 1, size: 40, cde803: 'CASE-1' }, undefined);
  expect(result).toEqual({ handlingRecordCount: 1, handlingRecordStatus: 'collected', handlingRecords: [{ step: '初审', result: '通过', opinion: '合成意见1', operator: '窗口人员全名', organization: '街道审核机构', handledAt: '2026-12-01T10:20:30', action: '', verificationResult: '核验通过', verificationNote: '合成核验说明' }] });
  expect(JSON.stringify(result)).not.toContain('excluded-secret');
});

it('accepts empty history for any source state without guessing pending status codes', async () => {
  const requestEmploymentHandlingRecords = vi.fn(async () => ({ total: 0, rows: [] }));
  expect(await enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords }, { ...raw, cdc137: 'unknown', cdc137Name: '待受理' })).toEqual({ handlingRecordCount: 0, handlingRecordStatus: 'collected', handlingRecords: [] });
  expect(requestEmploymentHandlingRecords).toHaveBeenCalledOnce();
});

it('rejects missing or masked join ids before making a request', async () => {
  const requestEmploymentHandlingRecords = vi.fn();
  for (const cde810 of [undefined, '', '***', 'CASE 1', 'A'.repeat(257)]) await expect(enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords }, { ...raw, cde810 })).rejects.toThrow('关联编号');
  expect(requestEmploymentHandlingRecords).not.toHaveBeenCalled();
});

it('paginates with the verified native page size and retains histories outside the application interval', async () => {
  const requestEmploymentHandlingRecords = vi.fn().mockResolvedValueOnce({ total: 41, rows: Array.from({ length: 40 }, (_, i) => event(i)) }).mockResolvedValueOnce({ total: 41, rows: [{ ...event(40), cde808: '2020-01-01T09:10:11' }] });
  const result = await enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords }, raw);
  expect(result.handlingRecordCount).toBe(41);
  expect(result.handlingRecords.at(-1)?.handledAt).toBe('2020-01-01T09:10:11');
  expect(requestEmploymentHandlingRecords).toHaveBeenNthCalledWith(2, { current: 2, size: 40, cde803: 'CASE-1' }, undefined);
});

it('preserves identical source events because the native table has no stable event key', async () => {
  const requestEmploymentHandlingRecords = vi.fn(async () => ({ total: 2, rows: [event(), event()] }));
  expect((await enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords }, raw)).handlingRecordCount).toBe(2);
});

it('rejects malformed, shortened, changed, excessive, and repeated pages', async () => {
  for (const response of [{ total: -1, rows: [] }, { total: 10001, rows: [] }, { total: 2, rows: [event()] }, { total: 1, rows: [null] }]) await expect(enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords: vi.fn(async () => response as any) }, raw)).rejects.toThrow('未保存本次结果');
  const full = Array.from({ length: 40 }, (_, i) => event(i));
  const changed = vi.fn().mockResolvedValueOnce({ total: 41, rows: full }).mockResolvedValueOnce({ total: 42, rows: [event(41), event(42)] });
  await expect(enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords: changed }, raw)).rejects.toThrow('总数发生变化');
  const repeated = vi.fn().mockResolvedValue({ total: 80, rows: full });
  await expect(enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords: repeated }, raw)).rejects.toThrow('重复分页');
});

it('honors cancellation before and after an awaited request without returning a partial result', async () => {
  const controller = new AbortController(); controller.abort();
  const requestEmploymentHandlingRecords = vi.fn();
  await expect(enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords }, raw, controller.signal)).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
  expect(requestEmploymentHandlingRecords).not.toHaveBeenCalled();
  const mid = new AbortController();
  const request = vi.fn(async () => { mid.abort(); return { total: 0, rows: [] }; });
  await expect(enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords: request }, raw, mid.signal)).rejects.toMatchObject({ code: 'TASK_CANCELLED' });
});

it('propagates request errors to the shared retry and task policy', async () => {
  const failure = new Error('synthetic timeout');
  await expect(enrichHrssEmploymentRecord({ requestEmploymentHandlingRecords: vi.fn(async () => { throw failure; }) }, raw)).rejects.toBe(failure);
});
