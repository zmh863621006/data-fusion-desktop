import type { LicenseGrant } from '../core/license/types';
import type { BusinessMatter } from '../core/query/types';
import type { StoredRecord } from '../core/storage/types';
import { isHrssStreetMatter } from '../core/hrss/matter-scopes';
import { buildWindowWorkload, normalizeWindowWorkloadFilters, type WindowWorkloadData, type WindowWorkloadScope } from '../core/hrss/window-workload';
import { SHENZHEN_SYSTEM_ID, shenzhenRecordMatterId } from '../plugins/shenzhen-integrated-services/catalog';
import { assertFeatureLicensed } from '../core/license/gate';
import { createHash } from 'node:crypto';

export interface WindowWorkloadPreview extends WindowWorkloadData {
  cases: Array<WindowWorkloadData['cases'][number] & { historyTruncated?: boolean }>;
  allowExport: boolean;
  detailLimit: number;
  detailsTruncated: boolean;
  caseTotal: number;
  eventTotal: number;
}
type ReadScope = { systemId: string; matterId: string; recordMatterId: string };
export interface WindowWorkloadDependencies {
  grant(): Promise<LicenseGrant | null>;
  matters(systemId: string): readonly BusinessMatter[];
  read(scopes: readonly ReadScope[]): Promise<{ records: StoredRecord[]; coverage: Array<Pick<WindowWorkloadScope, 'systemId' | 'matterId' | 'hasData' | 'lastSuccessAt' | 'queryRange' | 'collectionRanges'>> }>;
}
export const windowWorkloadPermissionKey = (grant: LicenseGrant) => JSON.stringify([grant.licenseId,
  [...grant.allowedSystems].sort(), Object.entries(grant.allowedMatters ?? {}).map(([id, ids]) => [id, [...ids].sort()]).sort(),
  grant.allowWindowWorkload === true, Boolean(grant.allowExport)]);

/** This service never logs in, queries source sites or trusts renderer-provided authorization scopes. */
export class WindowWorkloadService {
  constructor(private readonly dependencies: WindowWorkloadDependencies) {}

  private async activeGrant() {
    const grant = await this.dependencies.grant();
    if (!grant || grant.expiresAt <= Date.now()) throw new Error('LICENSE_REQUIRED: 请激活有效授权后查看窗口办件看板');
    assertFeatureLicensed(grant, 'window-workload');
    return grant;
  }

  private scopes(grant: LicenseGrant) {
    const scopes: Array<ReadScope & { matterName: string; queryAvailable?: boolean }> = [];
    for (const systemId of ['guangdong-hrss', SHENZHEN_SYSTEM_ID]) {
      if (!grant.allowedSystems.includes(systemId)) continue;
      const allowed = grant.allowedMatters?.[systemId];
      for (const matter of this.dependencies.matters(systemId)) {
        if (allowed && !allowed.includes(matter.id) || systemId === 'guangdong-hrss' && !isHrssStreetMatter(matter.id)) continue;
        scopes.push({ systemId, matterId: matter.id, recordMatterId: shenzhenRecordMatterId(systemId, matter.id),
          matterName: matter.name, queryAvailable: matter.queryAvailable });
      }
    }
    return scopes;
  }

  /** A lightweight access heartbeat; never reads or rebuilds business data. */
  async access(): Promise<{ scopeKey: string; allowExport: boolean }> {
    const grant = await this.activeGrant();
    if (!this.scopes(grant).length) throw new Error('LICENSE_MATTER_DENIED: 当前授权不包含窗口办件业务');
    return { scopeKey: createHash('sha256').update(windowWorkloadPermissionKey(grant)).digest('hex'), allowExport: Boolean(grant.allowExport) };
  }

  async full(input: unknown): Promise<WindowWorkloadData> {
    const filters = normalizeWindowWorkloadFilters(input);
    const grant = await this.activeGrant(), scopes = this.scopes(grant);
    if (!scopes.length || filters.systemId && !scopes.some(scope => scope.systemId === filters.systemId)) {
      throw new Error('LICENSE_MATTER_DENIED: 当前授权不包含所选窗口办件业务');
    }
    const selectedScopes = scopes.filter(scope => (!filters.systemId || scope.systemId === filters.systemId)
      && (!filters.matterKey || filters.matterKey === `${scope.systemId}:${scope.recordMatterId}`));
    const snapshot = await this.dependencies.read(selectedScopes);
    const histories = snapshot.records.reduce((count, row) => count + (Array.isArray(row.data.handlingRecords) ? row.data.handlingRecords.length : 0), 0);
    if (histories > 200_000) throw new Error('办理过程超过二十万条，请按来源系统或业务事项缩小统计范围');
    const data = buildWindowWorkload({ filters, records: snapshot.records, scopes: scopes.map(scope => ({ ...scope,
      ...(snapshot.coverage.find(item => item.systemId === scope.systemId && item.matterId === scope.matterId)
        ?? { hasData: false, lastSuccessAt: null }) })) });
    const current = await this.activeGrant();
    if (windowWorkloadPermissionKey(current) !== windowWorkloadPermissionKey(grant)) throw new Error('LICENSE_SCOPE_CHANGED: 授权已变化，请刷新窗口办件看板');
    return data;
  }

  async preview(input: unknown): Promise<WindowWorkloadPreview> {
    const grant = await this.activeGrant();
    const data = await this.full(input), detailLimit = 100;
    const current = await this.activeGrant();
    if (windowWorkloadPermissionKey(current) !== windowWorkloadPermissionKey(grant)) throw new Error('LICENSE_SCOPE_CHANGED: 授权已变化，请刷新窗口办件看板');
    return { ...data, cases: data.cases.slice(0, detailLimit).map(item => ({ ...item, history: item.history.slice(0, detailLimit),
      ...(item.history.length > detailLimit ? { historyTruncated: true } : {}) })), events: data.events.slice(0, detailLimit),
      allowExport: Boolean(current.allowExport),
      caseTotal: data.cases.length, eventTotal: data.events.length, detailLimit,
      detailsTruncated: data.cases.length > detailLimit || data.events.length > detailLimit || data.cases.some(item => item.history.length > detailLimit) };
  }
}
