import catalog from '../../plugins/guangdong-hrss/matter-catalog.json';

export const HRSS_SYSTEM_ID = 'guangdong-hrss';
export type HrssCollectionMode = 'list' | 'handling';

const humanResources = new Set(catalog.filter(matter => matter.departmentId === 'human-resources').map(matter => matter.id));
const street = new Set(catalog.filter(matter => matter.departmentId === 'subdistrict-office').map(matter => matter.id));

export function isHrssHumanResourcesMatter(matterId: string): boolean { return humanResources.has(matterId); }
export function isHrssStreetMatter(matterId: string): boolean { return street.has(matterId); }

/** A separate street-office entry never changes the old list entry's storage or authorization id. */
export function hrssBaseMatterId(matterId: string): string {
  const base = matterId.startsWith('street-') ? matterId.slice('street-'.length) : matterId;
  return street.has(matterId) && humanResources.has(base) ? base : matterId;
}

export function getHrssCollectionMode(matterId: string): HrssCollectionMode | undefined {
  return humanResources.has(matterId) ? 'list' : street.has(matterId) ? 'handling' : undefined;
}
