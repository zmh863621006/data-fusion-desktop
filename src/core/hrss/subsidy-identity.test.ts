import { describe, expect, it } from 'vitest';
import { canonicalHrssSubsidyRows, hrssSubsidyBusinessId } from './subsidy-identity';

describe('street subsidy canonical source identity', () => {
  it('keeps a legacy application key while adding the real source id', () => {
    const row = { recordKey: 'legacy-application-hash', applyBh: 'APPLICATION-1', sourceBusinessId: 'SOURCE-1' };
    expect(canonicalHrssSubsidyRows([row], [{ data: { recordKey: row.recordKey, applyBh: row.applyBh } }])).toEqual([row]);
  });
  it('updates the same saved case when its missing application number is assigned or changed', () => {
    const original = { recordKey: 'source-id-hash', applyBh: '', sourceBusinessId: 'SOURCE-1' };
    const assigned = canonicalHrssSubsidyRows([{ ...original, recordKey: 'new-application-hash', applyBh: 'APPLICATION-1' }], [{ data: original }])[0];
    const changed = canonicalHrssSubsidyRows([{ ...assigned, recordKey: 'changed-hash', applyBh: 'APPLICATION-2' }], [{ data: assigned }])[0];
    expect(assigned.recordKey).toBe(original.recordKey); expect(changed.recordKey).toBe(original.recordKey);
    expect(changed.applyBh).toBe('APPLICATION-2');
  });
  it('rejects conflicting saved aliases and colliding incoming cases', () => {
    const row = { recordKey: 'key-a', sourceBusinessId: 'SOURCE-1' };
    expect(() => canonicalHrssSubsidyRows([row], [{ data: row }, { data: { ...row, recordKey: 'key-b' } }])).toThrow('冲突');
    expect(() => canonicalHrssSubsidyRows([row, { recordKey: 'key-a', sourceBusinessId: 'SOURCE-2' }], [])).toThrow('冲突');
    expect(() => canonicalHrssSubsidyRows([row, { ...row, recordKey: 'key-b' }], [])).toThrow('冲突');
    expect(() => canonicalHrssSubsidyRows([{ ...row, sourceBusinessId: 'SOURCE-2' }], [{ data: row }])).toThrow('冲突');
    expect(() => canonicalHrssSubsidyRows([{ recordKey: 'key-a' }], [{ data: row }])).toThrow('冲突');
  });
  it('does not accept masked or unusable source identifiers', () => {
    for (const id of ['', '*masked*', '＊masked＊', 'two words', 'line\nbreak', 1.5]) expect(hrssSubsidyBusinessId(id)).toBeUndefined();
    expect(hrssSubsidyBusinessId('SOURCE-1')).toBe('SOURCE-1');
  });
});
