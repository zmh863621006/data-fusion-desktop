import { describe, expect, it, vi } from 'vitest';
import type { QueryCheckpoint } from '../../core/query/types';
import { querySpecialEquipment } from './query';
import type { EquipmentReadKind, EquipmentRow } from './client';

vi.mock('electron', () => ({ session: {} }));

const dates = ['2026-11-01', '2026-11-02'];
const selection = { page: 1, pageSize: 200, filters: { startDate: dates[0], endDate: dates[1], city: '440300' } };
function journal() {
  const saved = new Map<string, EquipmentRow[]>();
  const checkpoint: QueryCheckpoint = {
    load: vi.fn(async day => structuredClone(saved.get(day) ?? null)),
    save: vi.fn(async (day, rows) => { saved.set(day, structuredClone([...rows])); }),
  };
  return { saved, checkpoint };
}
function client() {
  return {
    apiCredentials: () => ({ revision: 1, status: 'present' as const }),
    assertSession: vi.fn(),
    applications: vi.fn(async (_revision: number, kind: EquipmentReadKind, date: string) => [
      kind === 'registration'
        ? { businessId: date, applyType: '1', decisionTime: date, nameOfUser: '测试单位' }
        : { id: date, approvalTime: date, name: '测试人员' },
    ]),
    equipment: vi.fn(async (_revision: number, application: EquipmentRow) => [{ id: application.businessId, certCode: '登记证' }]),
    registrationDocuments: vi.fn(async () => []),
    personnelDetails: vi.fn(async () => ({})),
    personnelDocuments: vi.fn(async () => []),
  };
}

describe('特种设备逐日只读续采', () => {
  it.each(['registration', 'personnel'] as const)('resumes only the failed day for %s and keeps day snapshots separate', async kind => {
    const { checkpoint, saved } = journal();
    const source = client(), original = source.applications.getMockImplementation()!;
    source.applications.mockImplementationOnce(original).mockRejectedValueOnce(new Error('later day unavailable'));
    await expect(querySpecialEquipment(source, kind, { ...selection, checkpoint })).rejects.toThrow('later day unavailable');
    expect([...saved.keys()]).toEqual([dates[0]]);
    expect(saved.get(dates[0])).toHaveLength(1);
    source.applications.mockClear();
    const result = await querySpecialEquipment(source, kind, { ...selection, checkpoint });
    expect(result.total).toBe(2);
    expect(source.applications).toHaveBeenCalledTimes(1);
    expect(source.applications.mock.calls[0][2]).toBe(dates[1]);
    expect(saved.get(dates[1])).toHaveLength(1);
    expect(saved.get(dates[0])![0].sourceRecordId).not.toBe(saved.get(dates[1])![0].sourceRecordId);
    expect(source.assertSession).toHaveBeenLastCalledWith(1);
  });

  it('restores a successful empty day without requesting its list again', async () => {
    const { checkpoint, saved } = journal(), source = client();
    source.applications.mockResolvedValue([]);
    const selected = { ...selection, filters: { ...selection.filters, endDate: dates[0] }, checkpoint };
    await querySpecialEquipment(source, 'registration', selected);
    expect(saved.get(dates[0])).toEqual([]);
    source.applications.mockClear();
    expect(await querySpecialEquipment(source, 'registration', selected)).toMatchObject({ rows: [], total: 0 });
    expect(source.applications).not.toHaveBeenCalled();
  });

  it('does not save a day if a linked equipment query failed', async () => {
    const { checkpoint, saved } = journal(), source = client();
    source.equipment.mockRejectedValueOnce(new Error('linked detail unavailable'));
    await expect(querySpecialEquipment(source, 'registration', { ...selection, checkpoint })).rejects.toThrow('linked detail unavailable');
    expect(saved.size).toBe(0);
  });

  it('checks cancellation after loading a cached day before any source request', async () => {
    const cancel = new AbortController(), source = client();
    const checkpoint: QueryCheckpoint = { load: async () => { cancel.abort(); return []; }, save: vi.fn() };
    await expect(querySpecialEquipment(source, 'registration', { ...selection, checkpoint, signal: cancel.signal })).rejects.toThrow();
    expect(source.applications).not.toHaveBeenCalled();
    expect(checkpoint.save).not.toHaveBeenCalled();
  });

  it('retains global conflicting-record protection for cached versus fresh rows', async () => {
    const { checkpoint, saved } = journal(), source = client();
    await querySpecialEquipment(source, 'personnel', { ...selection, checkpoint });
    saved.delete(dates[1]);
    source.applications.mockResolvedValueOnce([{ id: dates[0], approvalTime: dates[1], name: '不同人员' }]);
    await expect(querySpecialEquipment(source, 'personnel', { ...selection, checkpoint })).rejects.toThrow('内容不一致');
    expect(saved.has(dates[1])).toBe(false);
  });

  it('rejects a cached row without a stable business key', async () => {
    const source = client();
    const checkpoint: QueryCheckpoint = { load: async () => [{ name: 'invalid cached row' }], save: vi.fn() };
    await expect(querySpecialEquipment(source, 'personnel', { ...selection, checkpoint })).rejects.toThrow('稳定业务编号');
    expect(source.applications).not.toHaveBeenCalled();
  });
});
