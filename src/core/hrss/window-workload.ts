import { createHash } from 'node:crypto';
import { AppError } from '../errors/app-error';
import { isHrssStreetMatter } from './matter-scopes';
import { SHENZHEN_INSURANCE_MATTER, SHENZHEN_MATTERS, SHENZHEN_SYSTEM_ID, shenzhenRecordMatterId } from '../../plugins/shenzhen-integrated-services/catalog';

export interface WindowWorkloadFilters {
  startDate: string;
  endDate: string;
  systemId?: string;
  organization?: string;
  matterKey?: string;
  personKey?: string;
}
export interface WindowWorkloadScope {
  systemId: string;
  matterId: string;
  matterName: string;
  hasData: boolean;
  lastSuccessAt: number | null;
  queryAvailable?: boolean;
  queryRange?: { startDate: string | null; endDate: string | null; dateBasis?: string };
  collectionRanges?: WindowCollectionRange[];
}
export interface WindowCollectionRange {
  startDate: string | null;
  endDate: string | null;
  dateBasis?: string;
  partial?: boolean;
}
export interface WindowWorkloadRecord {
  systemId: string;
  matterId: string;
  recordKey: string;
  data: Record<string, unknown>;
  updatedAt?: number;
}
export interface WindowWorkloadInput {
  records: readonly WindowWorkloadRecord[];
  /** Generated from the current main-process license, never from renderer input. */
  scopes: readonly WindowWorkloadScope[];
  filters: WindowWorkloadFilters;
  now?: number;
}
export interface WindowWorkloadHistory {
  sourceRecordId: string;
  operator: string;
  reviewer: string;
  organization: string;
  operatorId: string;
  reviewerId: string;
  organizationId: string;
  handledAt: string;
  operatedAt: string;
  reviewedAt: string;
  receivedAt: string;
  completedAt: string;
  publicityStartedAt: string;
  step: string;
  action: string;
  result: string;
  rawResult: string;
  opinion: string;
  verificationResult?: string;
  verificationNote?: string;
  stageType: string;
  withdrawn: boolean;
}
export interface WindowWorkloadEvent {
  key: string;
  caseKey: string;
  systemId: string;
  systemName: string;
  matterKey: string;
  matterName: string;
  caseNumber: string;
  personKey: string;
  personName: string;
  organization: string;
  handledAt: string;
  role: 'operator' | 'reviewer';
  step: string;
  action: string;
  result: string;
  opinion: string;
  sourceRecordId: string;
}
export interface WindowWorkloadCase {
  key: string;
  systemId: string;
  systemName: string;
  matterKey: string;
  matterId: string;
  matterName: string;
  caseNumber: string;
  subjectName: string;
  organization: string;
  applicationDate: string;
  historyStatus: string;
  historyCount: number;
  history: WindowWorkloadHistory[];
}
export interface WindowWorkloadPerson {
  key: string;
  name: string;
  organization: string;
  systemId: string;
  systemName: string;
  caseCount: number;
  eventCount: number;
  acceptanceCount: number;
  reviewCount: number;
  lastHandledAt: string;
}
export interface WindowWorkloadData {
  generatedAt: number;
  filters: WindowWorkloadFilters;
  summary: {
    caseCount: number | null;
    eventCount: number | null;
    acceptanceCount: number | null;
    reviewCount: number | null;
    personCount: number | null;
    collectedMatterCount: number;
    authorizedMatterCount: number;
  };
  people: WindowWorkloadPerson[];
  daily: Array<{ date: string; caseCount: number; eventCount: number; hrssCount: number; shenzhenCount: number }>;
  matters: Array<{ key: string; systemId: string; matterId: string; name: string; caseCount: number; eventCount: number }>;
  stages: Array<{ key: string; name: string; eventCount: number }>;
  organizations: string[];
  sources: Array<{ id: string; name: string; caseCount: number; eventCount: number; personCount?: number; collectedMatterCount?: number; authorizedMatterCount?: number }>;
  cases: WindowWorkloadCase[];
  events: WindowWorkloadEvent[];
  coverage: {
    state: 'not-synced' | 'local-only' | 'partial' | 'synced';
    authorizedMatterCount: number;
    collectedMatterCount: number;
    unavailableMatterCount: number;
    incompleteCaseCount: number;
    missingPersonCount: number;
    missingTimeCount: number;
    automaticRecordCount: number;
    applicationRecordCount?: number;
    ambiguousRecordCount?: number;
    invalidCaseCount: number;
    conflictingRecordCount: number;
    lastSuccessAt: number | null;
    queryRanges: Array<WindowCollectionRange & { systemId: string; matterId: string; matterName: string }>;
    queryGaps?: Array<{ systemId: string; matterId: string; matterName: string; startDate: string; endDate: string; dateBasis?: string }>;
  };
  options: {
    sources: Array<{ value: string; label: string }>;
    matters: Array<{ value: string; label: string }>;
    organizations: Array<{ value: string; label: string }>;
    people: Array<{ value: string; label: string }>;
  };
}

const HRSS_SYSTEM_ID = 'guangdong-hrss';
const sourceNames: Record<string, string> = { [HRSS_SYSTEM_ID]: '广东人社 · 街道办', [SHENZHEN_SYSTEM_ID]: '深圳一体化' };
const shenzhenMatterIds = new Set(SHENZHEN_MATTERS.map(matter => matter.id));
const DAY = 86_400_000;
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid = (message: string) => new AppError('QUERY_INVALID', message, { retryable: false });

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Union actual queried intervals; a complete recollection resolves only the days it covers. */
export function mergeWindowCollectionRanges(input: readonly WindowCollectionRange[]): WindowCollectionRange[] {
  const groups = new Map<string, WindowCollectionRange[]>();
  for (const range of input) {
    const basis = text(range.dateBasis);
    const group = groups.get(basis) ?? []; group.push(range); groups.set(basis, group);
  }
  const output: WindowCollectionRange[] = [];
  for (const [basis, group] of groups) {
    const dated = group.filter(range => validDate(range.startDate ?? '') && validDate(range.endDate ?? '') && range.startDate! <= range.endDate!);
    const changes = new Map<number, { full: number; partial: number }>();
    for (const range of dated) {
      for (const [time, delta] of [[Date.parse(range.startDate! + 'T00:00:00Z'), 1], [Date.parse(range.endDate! + 'T00:00:00Z') + DAY, -1]]) {
        const change = changes.get(time) ?? { full: 0, partial: 0 };
        change[range.partial === true ? 'partial' : 'full'] += delta; changes.set(time, change);
      }
    }
    const boundaries = [...changes.keys()].sort((a, b) => a - b);
    let fullCount = 0, partialCount = 0;
    let previous: WindowCollectionRange | undefined;
    for (let index = 0; index + 1 < boundaries.length; index++) {
      const start = boundaries[index], end = boundaries[index + 1] - DAY;
      const change = changes.get(start)!; fullCount += change.full; partialCount += change.partial;
      if (fullCount + partialCount === 0) { previous = undefined; continue; }
      const partial = fullCount === 0;
      const startDate = new Date(start).toISOString().slice(0, 10), endDate = new Date(end).toISOString().slice(0, 10);
      if (previous && Boolean(previous.partial) === partial && Date.parse(previous.endDate! + 'T00:00:00Z') + DAY === start) previous.endDate = endDate;
      else { previous = { startDate, endDate, ...(basis ? { dateBasis: basis } : {}), ...(partial ? { partial: true } : {}) }; output.push(previous); }
    }
    if (dated.length !== group.length) output.push({ startDate: null, endDate: null, ...(basis ? { dateBasis: basis } : {}),
      ...(group.some(range => range.partial && !dated.includes(range)) ? { partial: true } : {}) });
  }
  return output;
}

export function defaultWindowWorkloadFilters(now = Date.now()): WindowWorkloadFilters {
  const today = new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
  return { startDate: today.slice(0, 4) + '-01-01', endDate: today };
}

/** Bound and validate the entire IPC filter object before using any field. */
export function normalizeWindowWorkloadFilters(input: unknown = undefined, now = Date.now()): WindowWorkloadFilters {
  if (input === undefined) return defaultWindowWorkloadFilters(now);
  if (!record(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) throw invalid('窗口统计筛选条件无效');
  const keys = ['startDate', 'endDate', 'systemId', 'organization', 'matterKey', 'personKey'];
  if (Object.keys(input).some(key => !keys.includes(key))) throw invalid('窗口统计包含未知筛选条件');
  const result: Record<string, string> = {};
  for (const key of keys) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length > 256 || /[\u0000-\u001f\u007f]/.test(value)) throw invalid('窗口统计筛选条件格式无效');
    if (value.trim()) result[key] = value.trim();
  }
  const defaults = defaultWindowWorkloadFilters(now);
  if (!result.startDate && !result.endDate) Object.assign(result, defaults);
  if (!result.startDate || !result.endDate || !validDate(result.startDate) || !validDate(result.endDate) || result.startDate > result.endDate) {
    throw invalid('请选择有效的办理日期范围');
  }
  if ((Date.parse(result.endDate + 'T00:00:00Z') - Date.parse(result.startDate + 'T00:00:00Z')) / DAY + 1 > 3660) throw invalid('窗口统计日期范围最多为3660天');
  if (result.systemId && !Object.hasOwn(sourceNames, result.systemId)) throw invalid('窗口统计来源系统无效');
  return result as unknown as WindowWorkloadFilters;
}

function dateTime(value: unknown): string {
  let valueText = text(value);
  if (/^\d{14}$/.test(valueText)) valueText = `${valueText.slice(0, 4)}-${valueText.slice(4, 6)}-${valueText.slice(6, 8)} ${valueText.slice(8, 10)}:${valueText.slice(10, 12)}:${valueText.slice(12, 14)}`;
  if (validDate(valueText)) return valueText;
  const parts = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(valueText);
  if (!parts || !validDate(parts[1]) || Number(parts[2]) > 23 || Number(parts[3]) > 59 || Number(parts[4]) > 59) return '';
  return parts[1] + ' ' + parts.slice(2).join(':');
}

function allowedScope(scope: WindowWorkloadScope): boolean {
  return scope.systemId === HRSS_SYSTEM_ID ? isHrssStreetMatter(scope.matterId)
    : scope.systemId === SHENZHEN_SYSTEM_ID && shenzhenMatterIds.has(scope.matterId);
}
function canonicalMatter(systemId: string, matterId: string): string { return shenzhenRecordMatterId(systemId, matterId); }
function matterKey(systemId: string, matterId: string): string { return systemId + ':' + canonicalMatter(systemId, matterId); }
function canonicalMatterName(scope: WindowWorkloadScope): string {
  return scope.systemId === SHENZHEN_SYSTEM_ID && canonicalMatter(scope.systemId, scope.matterId) === SHENZHEN_INSURANCE_MATTER
    ? '吸纳脱贫人口社保补贴和岗位补贴' : scope.matterName;
}
function projectedHistory(data: Record<string, unknown>): WindowWorkloadHistory[] {
  if (!Array.isArray(data.handlingRecords)) return [];
  return data.handlingRecords.filter(record).map(item => ({
    sourceRecordId: text(item.sourceRecordId) || text(item.bcea9j), operator: text(item.operator), reviewer: text(item.reviewer), organization: text(item.organization),
    operatorId: text(item.operatorId), reviewerId: text(item.reviewerId), organizationId: text(item.organizationId),
    handledAt: text(item.handledAt), operatedAt: text(item.operatedAt), reviewedAt: text(item.reviewedAt),
    receivedAt: text(item.receivedAt), completedAt: text(item.completedAt), publicityStartedAt: text(item.publicityStartedAt),
    step: text(item.step), action: text(item.action), result: text(item.result), rawResult: text(item.rawResult), opinion: text(item.opinion), stageType: text(item.stageType), withdrawn: item.withdrawn === true,
    verificationResult:text(item.verificationResult),verificationNote:text(item.verificationNote),
  }));
}

type CaseGroup = { records: WindowWorkloadRecord[]; aliases: Set<string>; scope: WindowWorkloadScope };
function groupCases(records: readonly WindowWorkloadRecord[], scopes: Map<string, WindowWorkloadScope>) {
  const aliases = new Map<string, CaseGroup>(), groups = new Set<CaseGroup>();
  const applicantNames = new Map<string, Set<string>>();
  let invalidCaseCount = 0;
  for (const row of records) {
    const namespace = matterKey(row.systemId, row.matterId), scope = scopes.get(namespace);
    if (!scope || !record(row.data)) continue;
    const identifiers = [text(row.recordKey) && 'stored:' + text(row.recordKey)];
    if (row.systemId === SHENZHEN_SYSTEM_ID) identifiers.push(text(row.data.applicationNumber) && 'application:' + text(row.data.applicationNumber),
      text(row.data.processNumber) && 'process:' + text(row.data.processNumber));
    else identifiers.push((text(row.data.applyBh) || text(row.data.slbh) || text(row.data.caseId)) && 'application:' + (text(row.data.applyBh) || text(row.data.slbh) || text(row.data.caseId)));
    const keys = identifiers.filter(Boolean).map(key => namespace + ':' + key);
    if (!keys.length) { invalidCaseCount++; continue; }
    const existing = [...new Set(keys.map(key => aliases.get(key)).filter((group): group is CaseGroup => !!group))];
    const group = existing[0] ?? { records: [], aliases: new Set<string>(), scope };
    groups.add(group);
    for (const merged of existing.slice(1)) {
      group.records.push(...merged.records);
      for (const alias of merged.aliases) { group.aliases.add(alias); aliases.set(alias, group); }
      groups.delete(merged);
    }
    group.records.push(row);
    for (const key of keys) { group.aliases.add(key); aliases.set(key, group); }
  }
  const cases = [...groups].map(group => {
    // Replace the complete prior snapshot with the newest one. Never append two historical snapshots.
    const latest = [...group.records].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
      || Number(b.data.handlingRecordStatus === 'collected') - Number(a.data.handlingRecordStatus === 'collected')
      || (Array.isArray(b.data.handlingRecords) ? b.data.handlingRecords.length : 0) - (Array.isArray(a.data.handlingRecords) ? a.data.handlingRecords.length : 0)
      || a.matterId.localeCompare(b.matterId))[0];
    const data = latest.data, scope = group.scope, history = projectedHistory(data);
    const canonical = canonicalMatter(scope.systemId, scope.matterId);
    const caseNumber = text(data.caseNumber) || text(data.applicationNumber) || text(data.applyBh) || text(data.slbh) || text(data.caseId) || text(data.processNumber);
    const item = {
      key: digest([...group.aliases].filter(alias => alias.includes(':application:')).sort()[0]
        || [...group.aliases].filter(alias => alias.includes(':process:')).sort()[0] || [...group.aliases].sort()[0]), systemId: scope.systemId, systemName: sourceNames[scope.systemId],
      matterKey: matterKey(scope.systemId, canonical), matterId: canonical, matterName: scope.matterName, caseNumber,
      subjectName: text(data.subjectName) || text(data.unitName) || text(data.name), organization: text(data.organization),
      applicationDate: dateTime(data.appliedAt) || dateTime(data.applyDate), historyStatus: text(data.handlingRecordStatus), historyCount: history.length, history,
    };
    // Internal classification evidence only: never add contact fields to the dashboard payload.
    applicantNames.set(item.key, new Set([text(data.name), text(data.applyName), text(data.applicantName), text(data.contactName),
      ...history.filter(explicitApplication).flatMap(entry => [entry.operator, entry.reviewer])].filter(Boolean)));
    return item;
  });
  return { cases, invalidCaseCount, applicantNames };
}

function explicitApplication(history: WindowWorkloadHistory): boolean {
  return history.stageType === 'shenqing' || /^(?:申请|提交申请|申请提交|个人申请|单位申请|网上申请|网上申报|申请人提交|申报|提交|补正申请|补充申请)$/.test(history.step.trim());
}

function administrativeOrganization(value: string): boolean {
  if (/公司|企业|对外服务|个人用户|申请人|申请单位/.test(value)) return false;
  return /街道(?:办事处)?|人力资源(?:和社会保障)?(?:局|部门|服务中心)|人社局|劳动(?:就业|保障)|公共就业|就业服务中心|人才服务中心|政务服务(?:中心|局)/.test(value);
}

function staffEvidence(item: WindowWorkloadCase, history: WindowWorkloadHistory, role: 'operator' | 'reviewer', applicantNames: ReadonlySet<string>): boolean {
  // Shenzhen's independent reviewer field explicitly identifies the workflow reviewer.
  if (item.systemId === SHENZHEN_SYSTEM_ID && role === 'reviewer') return true;
  const name = role === 'operator' ? history.operator : history.reviewer;
  if (name && applicantNames.has(name)) return false;
  // A source user id alone identifies an account, not an employee. Require workflow AND agency evidence.
  const staffStep = /受理|审核|审批|初审|复审|审查|认定|公示|支付|拨付|办结|核验|复核|核准|确认/.test(history.step);
  return staffStep && administrativeOrganization(history.organization || item.organization);
}

function automatic(history: WindowWorkloadHistory, name: string): boolean {
  return history.stageType === 'zidongrenwu' || /自动任务|系统自动/.test(history.action)
    || /^(?:系统|系统自动|自动任务|system)$/i.test(name);
}
function category(event: Pick<WindowWorkloadEvent, 'role' | 'step' | 'action'>): 'acceptance' | 'review' | 'other' {
  if (event.role === 'reviewer' || /审核|审批|初审|复审|审查/.test(event.step + event.action)) return 'review';
  return /受理/.test(event.step + event.action) ? 'acceptance' : 'other';
}
function aggregateEvents(cases: WindowWorkloadCase[], applicants: Map<string, Set<string>>) {
  const entries = new Map<string, WindowWorkloadEvent>(), conflicts = new Set<string>();
  let missingPersonCount = 0, missingTimeCount = 0, automaticRecordCount = 0, applicationRecordCount = 0, ambiguousRecordCount = 0;
  for (const item of cases) for (const [index, history] of item.history.entries()) {
    // This source node represents submission by the external applicant, not a window staff action.
    if (explicitApplication(history)) { applicationRecordCount++; continue; }
    const roles = item.systemId === SHENZHEN_SYSTEM_ID ? ['operator', 'reviewer'] as const : ['operator'] as const;
    for (const role of roles) {
      const rawName = role === 'operator' ? history.operator : history.reviewer;
      const personId = role === 'operator' ? history.operatorId : history.reviewerId;
      const rawTime = item.systemId === SHENZHEN_SYSTEM_ID ? role === 'operator' ? history.operatedAt : history.reviewedAt : history.handledAt;
      const handledAt = dateTime(rawTime);
      // An empty optional reviewer is not a second missing event.
      if (role === 'reviewer' && !rawName && !personId && !rawTime) continue;
      if (item.systemId === SHENZHEN_SYSTEM_ID && role === 'operator' && !rawName && !personId && !rawTime
        && (history.reviewer || history.reviewerId || history.reviewedAt)) continue;
      if (automatic(history, rawName)) { if (role === 'operator') automaticRecordCount++; continue; }
      const identified = Boolean(personId || rawName && !/[*＊•●]/.test(rawName));
      if (!identified) missingPersonCount++;
      if (!handledAt) missingTimeCount++;
      if (!identified || !handledAt) continue;
      if (!staffEvidence(item, history, role, applicants.get(item.key) ?? new Set())) { ambiguousRecordCount++; continue; }
      const personName = rawName || '未提供姓名';
      const organization = history.organization || item.organization;
      const personKey = digest([item.systemId, history.organizationId || organization, personId ? ['id', personId] : ['name', personName]]);
      const key = digest([item.key, history.sourceRecordId ? ['id', history.sourceRecordId] : ['index', index], role]);
      const event: WindowWorkloadEvent = { key, caseKey: item.key, systemId: item.systemId, systemName: item.systemName,
        matterKey: item.matterKey, matterName: item.matterName, caseNumber: item.caseNumber, personKey, personName,
        organization, handledAt, role, step: history.step, action: history.action, result: history.result, opinion: history.opinion, sourceRecordId: history.sourceRecordId };
      if (conflicts.has(key)) continue;
      const old = entries.get(key);
      if (old && JSON.stringify(old) !== JSON.stringify(event)) { conflicts.add(key); entries.delete(key); }
      else entries.set(key, event);
    }
  }
  return { events: [...entries.values()], missingPersonCount, missingTimeCount, automaticRecordCount, applicationRecordCount, ambiguousRecordCount, conflictingRecordCount: conflicts.size };
}

export function buildWindowWorkload(input: WindowWorkloadInput): WindowWorkloadData {
  const generatedAt = input.now ?? Date.now(), filters = normalizeWindowWorkloadFilters(input.filters, generatedAt);
  const scopes = new Map<string, WindowWorkloadScope>();
  for (const original of input.scopes) if (allowedScope(original)) {
    const scope = { ...original, matterName: canonicalMatterName(original) };
    const key = matterKey(scope.systemId, scope.matterId), previous = scopes.get(key);
    scopes.set(key, previous ? { ...previous, hasData: previous.hasData || scope.hasData,
      lastSuccessAt: Math.max(previous.lastSuccessAt ?? 0, scope.lastSuccessAt ?? 0) || null,
      queryAvailable: previous.queryAvailable !== false || scope.queryAvailable !== false,
      collectionRanges: mergeWindowCollectionRanges([...(previous.collectionRanges ?? (previous.queryRange ? [previous.queryRange] : [])),
        ...(scope.collectionRanges ?? (scope.queryRange ? [scope.queryRange] : []))]),
      queryRange: (scope.lastSuccessAt ?? 0) > (previous.lastSuccessAt ?? 0) ? scope.queryRange : previous.queryRange } : { ...scope });
  }
  const grouped = groupCases(input.records, scopes), all = aggregateEvents(grouped.cases, grouped.applicantNames);
  const sourceOptions = [...new Set([...scopes.values()].map(scope => scope.systemId))].sort().map(value => ({ value, label: sourceNames[value] }));
  const matterOptions = [...scopes.entries()].map(([value, scope]) => ({ value, label: sourceNames[scope.systemId] + ' · ' + scope.matterName }));
  const organizationOptions = [...new Set(all.events.map(event => event.organization).filter(Boolean))].sort().map(value => ({ value, label: value }));
  const latestPeople = new Map<string, WindowWorkloadEvent>();
  for (const event of all.events) {
    const previous = latestPeople.get(event.personKey);
    if (!previous || event.handledAt > previous.handledAt) latestPeople.set(event.personKey, event);
  }
  const personOptions = [...latestPeople.values()].map(event => ({ value: event.personKey,
    label: event.personName + ' · ' + (event.organization || '未提供机构') + ' · ' + event.systemName })).sort((a, b) => a.label.localeCompare(b.label));
  const selectedScopes = [...scopes.entries()].filter(([key, scope]) => (!filters.systemId || scope.systemId === filters.systemId) && (!filters.matterKey || key === filters.matterKey));
  const selectedScopeKeys = new Set(selectedScopes.map(([key]) => key));
  const events = all.events.filter(event => selectedScopeKeys.has(event.matterKey) && event.handledAt.slice(0, 10) >= filters.startDate && event.handledAt.slice(0, 10) <= filters.endDate
    && (!filters.organization || event.organization === filters.organization) && (!filters.personKey || event.personKey === filters.personKey))
    .sort((a, b) => b.handledAt.localeCompare(a.handledAt) || a.key.localeCompare(b.key));
  const caseKeys = new Set(events.map(event => event.caseKey)), cases = grouped.cases.filter(item => caseKeys.has(item.key));
  type Bucket = { cases: Set<string>; eventCount: number };
  const addBucket = (map: Map<string, Bucket>, key: string, event: WindowWorkloadEvent) => {
    const bucket = map.get(key) ?? { cases: new Set<string>(), eventCount: 0 };
    bucket.cases.add(event.caseKey); bucket.eventCount++; map.set(key, bucket); return bucket;
  };
  const byPerson = new Map<string, { row: WindowWorkloadPerson; cases: Set<string> }>();
  const byDay = new Map<string, Bucket & { hrssCount: number; shenzhenCount: number }>();
  const byMatter = new Map<string, Bucket>(), bySource = new Map<string, Bucket>();
  const stageCounts = new Map<string, number>();
  let acceptanceCount = 0, reviewCount = 0;
  for (const event of events) {
    const kind = category(event), person = byPerson.get(event.personKey) ?? { row: {
      key: event.personKey, name: event.personName, organization: event.organization, systemId: event.systemId, systemName: event.systemName,
      caseCount: 0, eventCount: 0, acceptanceCount: 0, reviewCount: 0, lastHandledAt: event.handledAt }, cases: new Set<string>() };
    person.cases.add(event.caseKey); person.row.eventCount++;
    if (kind === 'acceptance') { person.row.acceptanceCount++; acceptanceCount++; }
    if (kind === 'review') { person.row.reviewCount++; reviewCount++; }
    person.row.caseCount = person.cases.size; byPerson.set(event.personKey, person);
    const date = event.handledAt.slice(0, 10), day = byDay.get(date) ?? { cases: new Set<string>(), eventCount: 0, hrssCount: 0, shenzhenCount: 0 };
    day.cases.add(event.caseKey); day.eventCount++;
    if (event.systemId === HRSS_SYSTEM_ID) day.hrssCount++; else day.shenzhenCount++;
    byDay.set(date, day); addBucket(byMatter, event.matterKey, event); addBucket(bySource, event.systemId, event);
    const stage = event.step || event.action || '未提供环节'; stageCounts.set(stage, (stageCounts.get(stage) ?? 0) + 1);
  }
  const people = [...byPerson.values()].map(person => person.row)
    .sort((a, b) => b.eventCount - a.eventCount || b.caseCount - a.caseCount || a.name.localeCompare(b.name));
  const daily: WindowWorkloadData['daily'] = [];
  for (let day = Date.parse(filters.startDate + 'T00:00:00Z'); day <= Date.parse(filters.endDate + 'T00:00:00Z'); day += DAY) {
    const date = new Date(day).toISOString().slice(0, 10), rows = byDay.get(date);
    daily.push({ date, caseCount: rows?.cases.size ?? 0, eventCount: rows?.eventCount ?? 0,
      hrssCount: rows?.hrssCount ?? 0, shenzhenCount: rows?.shenzhenCount ?? 0 });
  }
  const matters = selectedScopes.map(([key, scope]) => { const rows = byMatter.get(key); return { key,
    systemId: scope.systemId, matterId: canonicalMatter(scope.systemId, scope.matterId), name: scope.matterName,
    caseCount: rows?.cases.size ?? 0, eventCount: rows?.eventCount ?? 0 }; });
  const sources = sourceOptions.filter(source => !filters.systemId || source.value === filters.systemId).map(source => {
    const rows = bySource.get(source.value);
    const scopesForSource = selectedScopes.filter(([, scope]) => scope.systemId === source.value);
    return { id: source.value, name: source.label, caseCount: rows?.cases.size ?? 0, eventCount: rows?.eventCount ?? 0,
      personCount: people.filter(person => person.systemId === source.value).length, collectedMatterCount: scopesForSource.filter(([, scope]) => scope.hasData).length,
      authorizedMatterCount: scopesForSource.length };
  });
  const selectedCases = grouped.cases.filter(item => selectedScopeKeys.has(item.matterKey));
  const selectedQuality = aggregateEvents(selectedCases, grouped.applicantNames);
  const collectedMatterCount = selectedScopes.filter(([, scope]) => scope.hasData).length;
  const hasLocal = selectedCases.length > 0, hasEvidence = collectedMatterCount > 0 || hasLocal;
  const count = (value: number) => hasEvidence ? value : null;
  const queryRanges: WindowWorkloadData['coverage']['queryRanges'] = selectedScopes.flatMap(([, scope]) =>
    mergeWindowCollectionRanges(scope.collectionRanges?.length ? scope.collectionRanges : [scope.queryRange ?? { startDate: null, endDate: null }])
      .map(range => ({ ...range, systemId: scope.systemId, matterId: canonicalMatter(scope.systemId, scope.matterId), matterName: scope.matterName })));
  const queryGaps: NonNullable<WindowWorkloadData['coverage']['queryGaps']> = [];
  const lastRange = new Map<string, WindowWorkloadData['coverage']['queryRanges'][number]>();
  for (const range of queryRanges) if (range.startDate && range.endDate) {
    const key = JSON.stringify([range.systemId, range.matterId, range.dateBasis ?? '']), previous = lastRange.get(key);
    if (previous?.endDate && Date.parse(range.startDate + 'T00:00:00Z') - Date.parse(previous.endDate + 'T00:00:00Z') > DAY) {
      queryGaps.push({ ...range, startDate: new Date(Date.parse(previous.endDate + 'T00:00:00Z') + DAY).toISOString().slice(0, 10),
        endDate: new Date(Date.parse(range.startDate + 'T00:00:00Z') - DAY).toISOString().slice(0, 10) });
    }
    lastRange.set(key, range);
  }
  const state = collectedMatterCount === selectedScopes.length && collectedMatterCount > 0
    ? queryRanges.some(range => range.partial) || queryGaps.length > 0 ? 'partial' : 'synced'
    : collectedMatterCount > 0 ? 'partial' : hasLocal ? 'local-only' : 'not-synced';
  return {
    generatedAt, filters,
    summary: { caseCount: count(caseKeys.size), eventCount: count(events.length), acceptanceCount: count(acceptanceCount),
      reviewCount: count(reviewCount), personCount: count(people.length), collectedMatterCount, authorizedMatterCount: selectedScopes.length },
    people, daily: hasEvidence ? daily : [], matters,
    stages: [...stageCounts].map(([name, eventCount]) => ({ key: digest(name), name, eventCount })).sort((a, b) => b.eventCount - a.eventCount || a.name.localeCompare(b.name)),
    organizations: organizationOptions.map(option => option.value), sources, cases, events,
    coverage: { state, authorizedMatterCount: selectedScopes.length, collectedMatterCount,
      unavailableMatterCount: selectedScopes.filter(([, scope]) => scope.queryAvailable === false).length,
      incompleteCaseCount: selectedCases.filter(item => !['collected', 'skipped-pending'].includes(item.historyStatus)).length,
      missingPersonCount: selectedQuality.missingPersonCount, missingTimeCount: selectedQuality.missingTimeCount, automaticRecordCount: selectedQuality.automaticRecordCount,
      applicationRecordCount: selectedQuality.applicationRecordCount,
      ambiguousRecordCount: selectedQuality.ambiguousRecordCount,
      invalidCaseCount: grouped.invalidCaseCount, conflictingRecordCount: selectedQuality.conflictingRecordCount,
      lastSuccessAt: Math.max(...selectedScopes.map(([, scope]) => scope.lastSuccessAt ?? 0), 0) || null,
      queryRanges, queryGaps },
    options: { sources: sourceOptions, matters: matterOptions, organizations: organizationOptions, people: personOptions },
  };
}
