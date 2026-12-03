import { describe, expect, it } from 'vitest';
import shenzhenCatalog from '../../plugins/shenzhen-integrated-services/matter-catalog.json';
import { hasHandlingRecords, hasHrssHandlingRecords, handlingColumns, handlingCountLabel, hrssHandlingStatusLabel, hrssStreetSubsidyBusType, readHandlingRecords } from './handling-records';

describe('case handling records shared by Guangdong and Shenzhen', () => {
  it('retains declared optional recognition verification fields in projections and exports',()=>{
    const records=readHandlingRecords([{verificationResult:'核验通过',verificationNote:'原始核验说明',token:'SECRET'}],'guangdong-hrss');
    expect(records[0]).toMatchObject({verificationResult:'核验通过',verificationNote:'原始核验说明'});
    expect(handlingColumns('guangdong-hrss',false,records).map(column=>column.key)).toContain('verificationNote');
    expect(handlingColumns('guangdong-hrss',true).map(column=>column.key)).toContain('verificationResult');
    expect(JSON.stringify(records)).not.toContain('SECRET');
  });
  it('does not assign a subsidy handling type to human lists or unverified street matters',()=>{
    for(const id of ['self-employment-identity','job-seeking-startup-subsidy','unemployment','street-unemployment',
      'street-employment-difficulty-recognition','street-poverty-alleviation-personnel','street-one-time-job-expansion-subsidy',
      'street-youth-internship-agreement','street-youth-internship-unit','street-graduate-tracking-service',
      'street-difficult-tracking-service','street-unemployment-tracking-service','startup-training','toString','__proto__']) {
      expect(hrssStreetSubsidyBusType(id)).toBeUndefined();
    }
    expect(hrssStreetSubsidyBusType('enterprise-hiring-difficult-personnel-subsidy')).toBe('02');
    expect(hrssStreetSubsidyBusType('street-self-employment-identity')).toBe('01');
    expect(hrssStreetSubsidyBusType('street-job-seeking-startup-subsidy')).toBe('02');
  });
  it('opens Shenzhen process history for its ten matters without widening the Guangdong gate', () => {
    for (const matter of shenzhenCatalog.matters) expect(hasHandlingRecords(shenzhenCatalog.id, matter.id)).toBe(true);
    expect(hasHandlingRecords(shenzhenCatalog.id, 'unregistered')).toBe(false);
    expect(hasHandlingRecords('other-system', shenzhenCatalog.matters[0].id)).toBe(false);
    expect(hasHandlingRecords('guangdong-hrss', 'startup-training')).toBe(true);
    expect(hasHandlingRecords('guangdong-hrss', 'unemployment')).toBe(false);
    expect(hasHandlingRecords('guangdong-hrss', 'street-unemployment')).toBe(false);
    expect(hasHandlingRecords('guangdong-hrss', 'street-graduate-tracking-service')).toBe(false);
    expect(hasHandlingRecords('guangdong-hrss', 'street-employment-difficulty-recognition')).toBe(true);
    expect(hasHandlingRecords('guangdong-hrss', 'street-job-seeking-startup-subsidy')).toBe(true);
    expect(hasHandlingRecords('guangdong-hrss', 'street-unregistered')).toBe(false);
    expect(hasHrssHandlingRecords(shenzhenCatalog.id, shenzhenCatalog.matters[0].id)).toBe(false);
  });

  it('keeps separate people and timestamps, legitimate duplicate events and only declared fields', () => {
    const item = { operator: '操作甲', reviewer: '审批乙', operatedAt: '2026-10-01 08:00:00', reviewedAt: '2026-11-02 09:00:00',
      receivedAt: '2026-09-30 10:00:00', completedAt: '2026-11-03 11:00:00', publicityStartedAt: '2026-11-01 12:00:00',
      action: '受理', step: '受理环节', handledAt: '2026-11-02 09:00:00', organization: '', result: '公示通过', rawResult: '无异议',
      opinion: '核验通过', withdrawn: true, sourceRecordId: '', stageType: 'shouli', accessToken: 'SECRET', nested: { secret: 'SECRET' } };
    const result = readHandlingRecords([null, 'bad', item, { ...item }], shenzhenCatalog.id);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ operator: '操作甲', reviewer: '审批乙', operatedAt: item.operatedAt, reviewedAt: item.reviewedAt,
      receivedAt: item.receivedAt, completedAt: item.completedAt, publicityStartedAt: item.publicityStartedAt, withdrawn: true, rawResult: '无异议' });
    expect(result[1]).toEqual(result[0]);
    expect(JSON.stringify(result)).not.toContain('SECRET');
    expect(handlingColumns(shenzhenCatalog.id).map(column => column.key)).toContain('reviewedAt');
    expect(handlingColumns('guangdong-hrss')).toHaveLength(7);
  });

  it('distinguishes an incomplete fetch from a confirmed empty process', () => {
    expect(handlingCountLabel(0, { handlingRecordStatus: 'failed', handlingRecords: [] })).toBe('待补齐');
    expect(handlingCountLabel(0, { handlingRecordStatus: 'failed', handlingRecords: [{}, {}] })).toBe('2（上次）');
    expect(handlingCountLabel(0, { handlingRecordStatus: 'collected', handlingRecords: [] })).toBe(0);
    expect(hrssHandlingStatusLabel('failed')).toBe('办理过程待补齐');
  });
});
