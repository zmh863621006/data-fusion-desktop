import { expect, it, vi } from 'vitest';
import type { LicenseGrant } from '../core/license/types';
import type { BusinessMatter } from '../core/query/types';
import type { StoredRecord } from '../core/storage/types';
import { WindowWorkloadService, type WindowWorkloadDependencies } from './window-workload-service';

const systemId = 'guangdong-hrss', street = 'enterprise-hiring-difficult-personnel-subsidy';
const filters = { startDate: '2026-12-01', endDate: '2026-12-03' };
const matter = (id: string): BusinessMatter => ({ id, name: id, uniqueKey: ['recordKey'], querySchema: [], query: vi.fn() });
const grant = (ids = [street]): LicenseGrant => ({ licenseId: 'isolated-window-workload', expiresAt: Date.now() + 86_400_000,
  allowedSystems: [systemId], allowedMatters: { [systemId]: ids }, allowExport: true, allowWindowWorkload: true });
const row = (index: number): StoredRecord => ({ systemId, matterId: street, recordKey: 'case-' + index, firstSeenAt: 1, updatedAt: 1,
  data: { applyBh: 'case-' + index, unitName: '测试单位', handlingRecordStatus: 'collected', handlingRecords: [
    { operator: '窗口人员甲', organization: '测试街道', handledAt: '2026-12-02 09:00:00', action: '受理', step: '受理' },
  ] } });
function dependencies(records: StoredRecord[] = []): WindowWorkloadDependencies {
  return { grant: vi.fn(async () => grant()), matters: vi.fn(id => id === systemId ? [matter('unemployment'), matter(street), matter('street-poverty-alleviation-personnel')] : []),
    read: vi.fn(async () => ({ records, coverage: [{ systemId, matterId: street, hasData: true, lastSuccessAt: Date.now() }] })) };
}
it('checks view/export/scope changes without reading or recomputing business data', async () => {
  const deps = dependencies(); let current = grant(); deps.grant = vi.fn(async () => current);
  const service = new WindowWorkloadService(deps), first = await service.access();
  expect(first.scopeKey).toMatch(/^[a-f0-9]{64}$/); expect(first.allowExport).toBe(true); expect(deps.read).not.toHaveBeenCalled();
  current = { ...current, allowExport: false }; const changed = await service.access(); expect(changed.scopeKey).not.toBe(first.scopeKey); expect(changed.allowExport).toBe(false);
  current = { ...current, allowWindowWorkload: false }; await expect(service.access()).rejects.toThrow('LICENSE_FEATURE_DENIED');
  current = grant(['unemployment']); await expect(service.access()).rejects.toThrow('LICENSE_MATTER_DENIED');
  expect(deps.read).not.toHaveBeenCalled();
});

it('reads only authorized window matters and never includes human-resources lists', async () => {
  const deps = dependencies([row(1)]);
  const data = await new WindowWorkloadService(deps).preview(filters);
  expect(deps.read).toHaveBeenCalledExactlyOnceWith([{ systemId, matterId: street, recordMatterId: street, matterName: street, queryAvailable: undefined }]);
  expect(data.summary).toMatchObject({ caseCount: 1, eventCount: 1 });
  expect(data.allowExport).toBe(true);
});

it('does not read storage for missing, expired, human-only or unrelated grants', async () => {
  for (const value of [null, { ...grant(), expiresAt: 1 }, { ...grant(), allowWindowWorkload: undefined }, { ...grant(), allowWindowWorkload: false }, grant(['unemployment']), { ...grant(), allowedSystems: ['government-info'] }]) {
    const deps = dependencies(); deps.grant = vi.fn(async () => value);
    await expect(new WindowWorkloadService(deps).preview(filters)).rejects.toThrow('LICENSE_');
    expect(deps.read).not.toHaveBeenCalled();
  }
});

it('denies a dashboard permission withdrawn during storage access before exposing any records', async () => {
  const deps = dependencies([row(1)]); let current = grant();
  deps.grant = vi.fn(async () => current);
  deps.read = vi.fn(async () => { current = { ...current, allowWindowWorkload: false }; return { records: [row(1)], coverage: [] }; });
  await expect(new WindowWorkloadService(deps).preview(filters)).rejects.toThrow('LICENSE_FEATURE_DENIED');
});

it('validates untrusted filters and rejects a source outside the license before storage', async () => {
  for (const value of [{ ...filters, scopes: [{ systemId }] }, { ...filters, startDate: '2026-02-30' }, { ...filters, systemId: 'shenzhen-integrated-services' }]) {
    const deps = dependencies();
    await expect(new WindowWorkloadService(deps).preview(value)).rejects.toThrow();
    expect(deps.read).not.toHaveBeenCalled();
  }
});

it('rechecks authority after asynchronous storage reads', async () => {
  const deps = dependencies([row(1)]); let current = grant();
  deps.grant = vi.fn(async () => current);
  deps.read = vi.fn(async () => { current = grant(['unemployment']); return { records: [row(1)], coverage: [] }; });
  await expect(new WindowWorkloadService(deps).preview(filters)).rejects.toThrow('LICENSE_SCOPE_CHANGED');
});

it('limits IPC detail previews without changing full counts or full export input', async () => {
  const records = Array.from({ length: 105 }, (_, index) => row(index));
  const service = new WindowWorkloadService(dependencies(records));
  const preview = await service.preview(filters), full = await service.full(filters);
  expect(preview).toMatchObject({ detailLimit: 100, detailsTruncated: true, caseTotal: 105, eventTotal: 105 });
  expect(preview.summary).toMatchObject({ caseCount: 105, eventCount: 105 });
  expect(preview.cases).toHaveLength(100); expect(preview.events).toHaveLength(100);
  expect(full.cases).toHaveLength(105); expect(full.events).toHaveLength(105);
});

it('limits reading to the selected source before applying storage size protections', async () => {
  const deps = dependencies(); const sz = 'shenzhen-integrated-services', id = 'small-enterprise-social-insurance-subsidy';
  deps.grant = vi.fn(async () => ({ ...grant(), allowedSystems: [systemId, sz], allowedMatters: { [systemId]: [street], [sz]: [id] } }));
  deps.matters = vi.fn(system => [matter(system === systemId ? street : id)]);
  deps.read = vi.fn(async (scopes: Parameters<WindowWorkloadDependencies['read']>[0]) => {
    if (scopes.some(scope => scope.systemId === systemId)) throw Error('unselected oversized ledger');
    return { records: [], coverage: [] };
  });
  await new WindowWorkloadService(deps).preview({ ...filters, systemId: sz });
  expect(deps.read).toHaveBeenCalledExactlyOnceWith([{ systemId: sz, matterId: id, recordMatterId: id, matterName: id, queryAvailable: undefined }]);
});

it('bounds total histories and labels nested preview truncation without changing exact totals', async () => {
  const record = row(1), history = (record.data.handlingRecords as object[])[0];
  record.data.handlingRecords = [history, ...Array.from({ length: 101 }, () => ({ operator: '', handledAt: '' }))];
  const result = await new WindowWorkloadService(dependencies([record])).preview(filters);
  expect(result.summary).toMatchObject({ eventCount: 1, caseCount: 1 });
  expect(result.detailsTruncated).toBe(true); expect(result.cases[0].historyTruncated).toBe(true); expect(result.cases[0].history).toHaveLength(100);
  record.data.handlingRecords = Array(200_001).fill(history);
  await expect(new WindowWorkloadService(dependencies([record])).preview(filters)).rejects.toThrow('办理过程超过');
});

it('does not return cached personal details when permission changes during the final preview check', async () => {
  const deps = dependencies([row(1)]);
  deps.grant = vi.fn().mockResolvedValueOnce(grant()).mockResolvedValueOnce(grant()).mockResolvedValueOnce(grant()).mockResolvedValueOnce(grant(['unemployment']));
  await expect(new WindowWorkloadService(deps).preview(filters)).rejects.toThrow('LICENSE_SCOPE_CHANGED');
});
