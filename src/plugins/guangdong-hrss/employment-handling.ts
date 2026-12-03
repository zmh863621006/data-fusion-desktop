import { AppError } from '../../core/errors/app-error';
import type { HrssStreetHandlingRecord, HrssStreetHandlingResult } from './street';

/** Source JyknryExamineHistory → 46f8.l: this reads audit history, not the write-side audit action. */
export const HRSS_EMPLOYMENT_HANDLING_PATH = '/employment/main/rest/e/v1/jyyz/jyknry/audit/page';
export interface HrssEmploymentHandlingClient {
  requestEmploymentHandlingRecords(params: Record<string, unknown>, signal?: AbortSignal): Promise<{ rows: Record<string, unknown>[]; total: number }>;
}
export interface HrssEmploymentHandlingRecord extends HrssStreetHandlingRecord {
  verificationResult: string;
  verificationNote: string;
}
export interface HrssEmploymentHandlingResult extends HrssStreetHandlingResult {
  handlingRecords: HrssEmploymentHandlingRecord[];
}

const cancelled = (signal?: AbortSignal) => { if (signal?.aborted) throw new AppError('TASK_CANCELLED', '回流任务已取消'); };
const failed = (message: string) => new AppError('REMOTE_REQUEST_FAILED', `${message}，未保存本次结果`, { retryable: false, reason: 'HRSS_EMPLOYMENT_HANDLING_INVALID' });
const scalar = (value: unknown): string => typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';

/** The source list navigates with cde810, which the history component sends as cde803. */
export async function enrichHrssEmploymentRecord(client: HrssEmploymentHandlingClient, raw: Record<string, unknown>, signal?: AbortSignal): Promise<HrssEmploymentHandlingResult> {
  cancelled(signal);
  const businessId = scalar(raw.cde810);
  if (!businessId || businessId.length > 256 || /[\s*＊•●\u0000-\u001f]/.test(businessId)) throw failed('就业困难人员认定列表缺少可用的审核记录关联编号');
  // The native component offers 10/20/30/40. Use its real upper page size rather than inventing a larger one.
  const pageSize = 40, maxRecords = 10_000;
  const records: HrssEmploymentHandlingRecord[] = [], fingerprints = new Set<string>();
  let expected: number | undefined;
  for (let current = 1; current <= maxRecords / pageSize; current++) {
    cancelled(signal);
    const response = await client.requestEmploymentHandlingRecords({ current, size: pageSize, cde803: businessId }, signal);
    cancelled(signal);
    if (!Number.isSafeInteger(response.total) || response.total < 0 || response.total > maxRecords || !Array.isArray(response.rows)) throw failed('就业困难人员审核记录总数无效或超出保护限制');
    expected ??= response.total;
    if (response.total !== expected) throw failed('回流期间就业困难人员审核记录总数发生变化');
    if (response.rows.length !== Math.min(pageSize, expected - records.length)) throw failed('就业困难人员审核记录分页条数与总数不一致');
    if (response.rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw failed('就业困难人员审核记录包含无法识别的数据');
    // The source table uses the array index as its row key. Do not invent a unique event id or merge identical events.
    const fingerprint = JSON.stringify(response.rows);
    if (response.rows.length && fingerprints.has(fingerprint)) throw failed('就业困难人员审核记录包含重复分页');
    fingerprints.add(fingerprint);
    for (const row of response.rows) records.push({
      step: scalar(row.cde804Name), result: scalar(row.cde805Name), opinion: scalar(row.aae203),
      operator: scalar(row.cde806Name), organization: scalar(row.cde807Name), handledAt: scalar(row.cde808),
      action: '', verificationResult: scalar(row.bdz430Name), verificationNote: scalar(row.bdz431),
    });
    if (records.length === expected) return { handlingRecordCount: records.length, handlingRecordStatus: 'collected', handlingRecords: records };
  }
  throw failed('就业困难人员审核记录尚未获取完整');
}
