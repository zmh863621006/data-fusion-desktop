import { handlingCacheFingerprint } from '../../core/query/handling-cache';
import { hrssStreetStatus } from './street';
import { hrssStreetSubsidyBusType, isHrssEmploymentHandlingMatter } from '../../core/hrss/handling-records';
import type { HrssListSource, HrssMatterDefinition } from './catalog';

const text = (value: unknown) => typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
const identity = (value: unknown) => { const result = text(value); return result && result.length <= 256 && !/[\s*＊•●\u0000-\u001f]/.test(result) ? result : ''; };
const terminalSubsidy = new Set(['07', '08', '09', '10', '11', '12', '99']);

/** Application numbers may be assigned or corrected later; bzd417 remains the source history identity. */
export function hrssHandlingCacheKey(definition: HrssMatterDefinition, source: HrssListSource, raw: Record<string, unknown>): string | undefined {
  const busType = hrssStreetSubsidyBusType(definition.id), businessId = identity(raw.bzd417);
  if (busType && businessId) return handlingCacheFingerprint('guangdong-hrss:subsidy-key', [source.id, busType, businessId]);
}

/** Source list state, never an empty or nonempty history response, establishes completion. */
export function hrssHandlingCacheFingerprint(definition: HrssMatterDefinition, source: HrssListSource,
  raw: Record<string, unknown>, projected: Record<string, unknown>): string | undefined {
  const busType = hrssStreetSubsidyBusType(definition.id);
  if (busType) {
    let status: string;
    try { status = hrssStreetStatus(raw); } catch { return; }
    const businessId = identity(raw.bzd417);
    if (!terminalSubsidy.has(status) || !businessId) return;
    return handlingCacheFingerprint('guangdong-hrss:subsidy', [definition.id, source.id, busType, businessId, status,
      ...['bbe955Name', 'shhzDate', 'sphzDate', 'bczf52', 'bccfa4Name'].map(key => text(raw[key]))]);
  }
  if (isHrssEmploymentHandlingMatter(definition.id)) {
    const businessId = identity(raw.cde810), status = text(raw.cdc137Name);
    if (!businessId || !['审核通过', '审核不通过', '已办结', '认定通过', '认定不通过'].includes(status)) return;
    return handlingCacheFingerprint('guangdong-hrss:recognition', [definition.id, source.id, businessId,
      ...['cdc137', 'cdc137Name', 'bcca2g', 'bcca2gName', 'cde808', 'bcc091', 'bcca2mName'].map(key => text(raw[key]))]);
  }
  if (definition.id === 'startup-training' && source.id === 'training-completed' && projected.currentLink === '已办结' && identity(projected.caseId)) {
    return handlingCacheFingerprint('guangdong-hrss:training', [source.id, projected.caseId,
      ...['currentLink', 'completedDate', 'completedResult', 'payStatus', 'payDate', 'recoveryStatus'].map(key => text(projected[key]))]);
  }
}
