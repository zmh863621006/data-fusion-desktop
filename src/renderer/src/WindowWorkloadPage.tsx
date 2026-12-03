import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import type { WindowWorkloadData, WindowWorkloadFilters } from '../../core/hrss/window-workload';
import type { WindowAutoReturnState } from '../../core/hrss/auto-return';
import { handlingColumns } from '../../core/hrss/handling-records';
import { AppIcon } from './AppIcon';
import { Modal } from './Modal';
import { WindowAutoReturnStatus } from './WindowAutoReturn';
import { isWindowWorkloadAccessError, type WindowWorkloadAccessState } from './WindowWorkloadAccess';
export { isWindowWorkloadAccessError } from './WindowWorkloadAccess';
import './WindowWorkloadPage.css';

export interface WindowWorkloadViewData extends WindowWorkloadData {
  cases: Array<WindowWorkloadData['cases'][number] & { historyTruncated?: boolean }>;
  detailLimit?: number;
  detailsTruncated?: boolean;
  caseTotal?: number;
  eventTotal?: number;
}
export interface WindowWorkloadExportResult { path: string; caseCount?: number; eventCount?: number }
export interface WindowWorkloadPageProps {
  load(filters: WindowWorkloadFilters): Promise<WindowWorkloadViewData>;
  onExport?(filters: WindowWorkloadFilters): Promise<WindowWorkloadExportResult | null>;
  onOpenExport?(path: string): Promise<void>;
  onFullscreen?(): void | Promise<void>;
  onClose?(): void;
  initialData?: WindowWorkloadViewData;
  refreshToken?: number;
  autoReturnStates?: readonly WindowAutoReturnState[];
  access?: WindowWorkloadAccessState;
}

export function defaultWindowWorkloadFilters(now = Date.now()): WindowWorkloadFilters {
  const today = new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
  return { startDate: today.slice(0, 4) + '-01-01', endDate: today };
}
const number = (value: number | null | undefined) => value == null ? '—' : value.toLocaleString('zh-CN');
const text = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value) || '—' : typeof value === 'boolean' ? value ? '是' : '否' : '—';
const stamp = (value: number | null) => value === null ? '尚未回流' : new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(value);
const width = (value: number, max: number) => ({ '--workload-width': `${max > 0 ? Math.max(0, Math.min(100, value / max * 100)) : 0}%` } as CSSProperties);
const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

export function WindowWorkloadPage({ load, onExport, onOpenExport, onFullscreen, onClose, initialData, refreshToken, autoReturnStates = [], access }: WindowWorkloadPageProps) {
  const [filters, setFilters] = useState<WindowWorkloadFilters>(() => initialData?.filters ?? defaultWindowWorkloadFilters());
  const [draft, setDraft] = useState<WindowWorkloadFilters>(filters);
  const [loadedData, setData] = useState<WindowWorkloadViewData | null>(initialData ?? null);
  const [dataScope, setDataScope] = useState(access?.scopeKey);
  const accessBlocked = Boolean(access && (access.status === 'checking' || access.status === 'denied' || !access.scopeKey));
  const scopeChanged = Boolean(access && dataScope !== access.scopeKey);
  const data = accessBlocked || scopeChanged ? null : loadedData;
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [revision, setRevision] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportResult, setExportResult] = useState<WindowWorkloadExportResult | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [distribution, setDistribution] = useState<'matters' | 'stages'>('matters');
  const [person, setPerson] = useState<WindowWorkloadData['people'][number] | null>(null);
  const [detail, setDetail] = useState<WindowWorkloadViewData | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [refreshing, setRefreshing] = useState(false), [backgroundError, setBackgroundError] = useState(''), [backgroundRevision, setBackgroundRevision] = useState(0);
  const generation = useRef(0), detailGeneration = useRef(0), exportLock = useRef(false), mounted = useRef(true);
  const mainLoading = useRef(!initialData), backgroundBusy = useRef(false), backgroundToken = useRef(refreshToken), latestToken = useRef(refreshToken), dataRef = useRef(data);
  const loadRef = useRef(load), root = useRef<HTMLElement>(null);
  const accessRef = useRef(access), lastAccessScope = useRef(access?.scopeKey);
  accessRef.current = access;
  loadRef.current = load; latestToken.current = refreshToken; dataRef.current = data;

  const closeDetail = () => { detailGeneration.current++; setPerson(null); setDetail(null); setDetailError(''); setDetailLoading(false); };
  const revokeView = () => {
    generation.current++; closeDetail(); mainLoading.current = false; setData(null); setLoading(false); setExportResult(null); setBackgroundError('');
    setError('当前授权无法查看此窗口统计，请刷新授权后重试。');
  };
  useLayoutEffect(() => {
    const changed = lastAccessScope.current !== access?.scopeKey;
    if (accessBlocked || changed) {
      generation.current++; closeDetail(); setData(null); setExportResult(null); setActionError(''); setBackgroundError('');
      if (access?.status === 'denied') setError('当前授权无法查看此窗口统计，请刷新授权后重试。');
      if (changed && access?.scopeKey) {
        const next = { startDate: filters.startDate, endDate: filters.endDate };
        setFilters(next); setDraft(next);
      }
    }
    lastAccessScope.current = access?.scopeKey;
  }, [access?.scopeKey, accessBlocked]);
  useEffect(() => {
    if (accessBlocked) { mainLoading.current = false; setLoading(false); return; }
    let disposed = false;
    const current = ++generation.current;
    const tokenAtStart = latestToken.current;
    mainLoading.current = true; setLoading(true); setError(''); setBackgroundError('');
    void Promise.resolve().then(() => disposed || current !== generation.current ? null : loadRef.current(filters)).then(result => {
      if (result && !disposed && current === generation.current) { setData(result); setDataScope(accessRef.current?.scopeKey); setError(''); backgroundToken.current = tokenAtStart; }
    }).catch(cause => {
      if (disposed || current !== generation.current) return;
      if (isWindowWorkloadAccessError(cause)) revokeView();
      else setError('本地办件统计暂时无法读取，请重试。');
    }).finally(() => { if (!disposed && current === generation.current) { mainLoading.current = false; setLoading(false); } });
    return () => { disposed = true; };
  }, [filters, revision, access?.scopeKey, accessBlocked]);
  useEffect(() => {
    if (accessBlocked || scopeChanged || access?.status === 'unconfirmed' || refreshToken === undefined || backgroundToken.current === refreshToken || !dataRef.current || loading || mainLoading.current || backgroundBusy.current) return;
    const current = generation.current, tokenAtStart = refreshToken, savedFilters = { ...dataRef.current.filters };
    backgroundBusy.current = true; setRefreshing(true);
    void Promise.resolve().then(() => loadRef.current(savedFilters)).then(result => {
      if (mounted.current && current === generation.current) { setData(result); setBackgroundError(''); }
    }).catch(cause => {
      if (!mounted.current || current !== generation.current) return;
      if (isWindowWorkloadAccessError(cause)) revokeView();
      else setBackgroundError('本地统计自动刷新暂未完成，当前保留上次结果。');
    }).finally(() => {
      backgroundBusy.current = false;
      if (current === generation.current) backgroundToken.current = tokenAtStart;
      if (mounted.current) { setRefreshing(false); setBackgroundRevision(value => value + 1); }
    });
  }, [refreshToken, loading, backgroundRevision, accessBlocked, scopeChanged, access?.status]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; detailGeneration.current++; }; }, []);
  useEffect(() => {
    const changed = () => setFullscreen(document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  const refresh = () => { generation.current++; closeDetail(); setRevision(value => value + 1); };
  const query = (event: FormEvent) => {
    event.preventDefault();
    if (!validDate(draft.startDate) || !validDate(draft.endDate) || draft.startDate > draft.endDate) {
      setActionError('请选择有效的办理日期范围，开始日期不能晚于结束日期。'); return;
    }
    generation.current++; closeDetail(); setActionError(''); setExportResult(null); setFilters({ ...draft });
  };
  const changeSource = (systemId: string) => setDraft(value => ({ ...value, systemId, organization: '', matterKey: '', personKey: '' }));
  const openPerson = async (selected: WindowWorkloadData['people'][number]) => {
    if (!data) return;
    const current = ++detailGeneration.current;
    setPerson(selected); setDetail(null); setDetailLoading(true); setDetailError('');
    try {
      const result = await loadRef.current({ ...data.filters, personKey: selected.key });
      if (current === detailGeneration.current) setDetail(result);
    } catch (cause) {
      if (current !== detailGeneration.current) return;
      if (isWindowWorkloadAccessError(cause)) revokeView(); else setDetailError('此人员的办件明细暂时无法读取，请重试。');
    } finally { if (current === detailGeneration.current) setDetailLoading(false); }
  };
  const exportData = async () => {
    if (!onExport || !data || exportLock.current) return;
    exportLock.current = true; setExporting(true); setActionError(''); setExportResult(null);
    const current = generation.current;
    try {
      const result = await onExport({ ...data.filters });
      if (current === generation.current) setExportResult(result);
    } catch (cause) {
      if (current === generation.current) {
        if (isWindowWorkloadAccessError(cause)) revokeView(); else setActionError('导出未完成，请检查本机目录或当前授权后重试。');
      }
    } finally { exportLock.current = false; if (mounted.current) setExporting(false); }
  };
  const toggleFullscreen = async () => {
    setActionError('');
    try {
      if (onFullscreen) await onFullscreen();
      else if (document.fullscreenElement === root.current) await document.exitFullscreen();
      else await root.current?.requestFullscreen();
    } catch { if (mounted.current) setActionError('全屏暂时无法打开，请稍后重试。'); }
  };
  const summary = data?.summary, options = data?.options;
  const stages = data?.stages;
  const selectedDistribution = (distribution === 'stages' ? [...(stages ?? [])] : (data?.matters ?? []).map(matter => ({ key: matter.key, name: matter.name, eventCount: matter.eventCount })))
    .sort((left, right) => right.eventCount - left.eventCount || left.name.localeCompare(right.name, 'zh-CN'));
  const hasEvidence = summary?.eventCount !== null && summary?.eventCount !== undefined;
  return <section ref={root} className="window-workload" aria-label="窗口人员办件看板" aria-busy={loading || refreshing}>
    <header className="ww-header"><div><span className="ww-eyebrow">本机业务统计</span><h1>窗口人员办件看板</h1><p>广东人社 · 街道办与深圳一体化统一统计</p></div>
      <div className="ww-actions"><button type="button" className="secondary" onClick={refresh} disabled={loading}><AppIcon name="refresh" size={17} />{loading ? '刷新中…' : '刷新统计'}</button>
        <button type="button" className="secondary" onClick={() => void toggleFullscreen()}><AppIcon name="dashboard" size={17} />{fullscreen ? '退出全屏' : '全屏展示'}</button>
        {onExport && <button type="button" className="primary" disabled={!data || loading || exporting || access?.status === 'unconfirmed'} aria-busy={exporting} onClick={() => void exportData()}><AppIcon name="download" size={17} />{exporting ? '正在导出…' : '导出报表'}</button>}
        {onClose && <button type="button" className="secondary ww-close" aria-label="关闭窗口人员看板" onClick={onClose}><AppIcon name="close" size={18} /></button>}</div></header>
    <form className="ww-filters" onSubmit={query} aria-label="窗口统计筛选">
      <label><span>办理开始日期</span><input type="date" required value={draft.startDate} onChange={event => setDraft(value => ({ ...value, startDate: event.target.value }))} /></label>
      <label><span>办理截止日期</span><input type="date" required value={draft.endDate} onChange={event => setDraft(value => ({ ...value, endDate: event.target.value }))} /></label>
      <label><span>来源系统</span><select value={draft.systemId ?? ''} onChange={event => changeSource(event.target.value)}><option value="">全部系统</option>{options?.sources.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <label><span>街道／机构</span><select value={draft.organization ?? ''} onChange={event => setDraft(value => ({ ...value, organization: event.target.value, personKey: '' }))}><option value="">全部机构</option>{options?.organizations.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <label><span>业务事项</span><select value={draft.matterKey ?? ''} onChange={event => setDraft(value => ({ ...value, matterKey: event.target.value }))}><option value="">全部事项</option>{options?.matters.filter(item => !draft.systemId || item.value.startsWith(draft.systemId + ':')).map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <label><span>办理人员</span><select value={draft.personKey ?? ''} onChange={event => setDraft(value => ({ ...value, personKey: event.target.value }))}><option value="">全部人员</option>{options?.people.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select></label>
      <button type="submit" className="primary" disabled={loading}>查询</button>
    </form>
    {error && <p className="ww-notice error" role="alert">{error}{data && <span>当前保留上次读取成功的统计。</span>}<button type="button" className="link-button" disabled={loading} onClick={refresh}>重新读取</button></p>}
    {actionError && <p className="ww-notice error" role="alert">{actionError}</p>}
    {exportResult && !accessBlocked && !scopeChanged && <p className="ww-notice success" role="status">报表已导出{exportResult.caseCount !== undefined ? `，共 ${number(exportResult.caseCount)} 个办件` : ''}{exportResult.eventCount !== undefined ? `、${number(exportResult.eventCount)} 条办理记录` : ''}。{onOpenExport && <button type="button" className="link-button" onClick={() => { void onOpenExport(exportResult.path).catch(() => { if (mounted.current) setActionError('导出目录暂时无法打开，请重试。'); }); }}>打开导出目录</button>}</p>}
    {access?.status === 'unconfirmed' && <p className="ww-review-note" role="status">当前权限暂待确认{data ? '，保留上次已确认范围的本地统计，暂不可导出' : '，确认后再加载本地统计'}。</p>}
    {!accessBlocked && !scopeChanged && <WindowAutoReturnStatus states={autoReturnStates} />}
    {backgroundError && <p className="ww-review-note" role="status">{backgroundError}</p>}
    {data && <div className="ww-context"><span>统计期间 <b>{data.filters.startDate} 至 {data.filters.endDate}</b></span><span>最近完成回流 <b>{stamp(data.coverage.lastSuccessAt)}</b></span><span>{data.coverage.state === 'not-synced' ? '等待首次回流' : data.coverage.state === 'local-only' ? '仅本机历史资料' : data.coverage.state === 'partial' ? '部分事项或采集区间仍有空缺' : '已读取本机采集结果'}</span></div>}
    <div className="ww-kpis" aria-label="窗口办件概览">{[
      ['涉及办件数', summary?.caseCount, '件', '同一办件在所选范围内计一次'],
      ['工作人员办理次数', summary?.eventCount, '次', '已识别工作人员的实际操作'],
      ['受理次数', summary?.acceptanceCount, '次', '已核实为受理的人员操作'],
      ['审核审批次数', summary?.reviewCount, '次', '按对应操作与审批时间统计'],
      ['参与人员数', summary?.personCount, '人', '按系统、机构及人员标识区分'],
    ].map(([label, value, unit, note]) => <article key={String(label)}><span>{label}</span><strong>{number(value as number | null | undefined)}<small>{unit}</small></strong><p>{note}</p></article>)}
      <article><span>事项采集覆盖</span><strong>{number(summary?.collectedMatterCount)}<em> / {number(summary?.authorizedMatterCount)}</em><small>项</small></strong><p>已有本地资料，不代表期间采集完整</p></article></div>
    {!data && <div className="ww-initial" role="status"><AppIcon name={error ? 'warning' : 'dashboard'} size={34} /><h2>{loading ? '正在整理本地办理记录' : error ? '等待重新读取' : '等待首次回流'}</h2><p>按本机已采集办件汇总，未采集的指标显示为“—”。</p></div>}
    {data && <>
      <section className="ww-sources" aria-label="两系统办件对比">{data.sources.map(source => <article key={source.id} className={source.id === 'guangdong-hrss' ? 'hrss' : 'shenzhen'}>
        <div className="ww-source-heading"><span className="ww-source-mark" /><h2>{source.name}</h2><small>{number(source.collectedMatterCount)} / {number(source.authorizedMatterCount)} 项已有资料</small></div>
        <div className="ww-source-metrics"><div><span>工作人员办理</span><strong>{source.collectedMatterCount || source.eventCount ? number(source.eventCount) : '—'}<small>次</small></strong></div><div><span>涉及办件</span><strong>{source.collectedMatterCount || source.caseCount ? number(source.caseCount) : '—'}<small>件</small></strong></div><div><span>参与人员</span><strong>{source.collectedMatterCount || source.personCount ? number(source.personCount) : '—'}<small>人</small></strong></div></div>
      </article>)}</section>
      {(data.coverage.ambiguousRecordCount ?? 0) > 0 && <p className="ww-review-note" role="status"><AppIcon name="document" size={16} /><span>有 {number(data.coverage.ambiguousRecordCount)} 条记录的人员身份待核对，暂未计入工作人员办理量。原始办理过程仍保留。</span></p>}
      <div className="ww-panels"><section className="ww-panel ww-ranking"><div className="ww-panel-title"><div><span>人员工作量</span><h2>人员办理量排行</h2></div><small>按办理次数</small></div>
        {data.people.length ? <ol className="ww-person-bars">{data.people.slice(0, 8).map((item, index) => <li key={item.key}><button type="button" onClick={() => void openPerson(item)} aria-label={`查看${item.name}的办件明细`}><span className="ww-rank">{index + 1}</span><span className="ww-person-label"><b>{item.name}</b><small>{item.organization || '机构未提供'} · {item.systemName}</small><i style={width(item.eventCount, Math.max(...data.people.map(value => value.eventCount), 1))}><b /></i></span><strong>{number(item.eventCount)}<small>次</small></strong></button></li>)}</ol> : <Empty hasEvidence={hasEvidence} />}</section>
        <section className="ww-panel ww-trend"><div className="ww-panel-title"><div><span>期间变化</span><h2>每日办理趋势</h2></div><small>办理次数</small></div><DailyTrend daily={data.daily} hasEvidence={hasEvidence} /></section>
        <section className="ww-panel ww-distribution"><div className="ww-panel-title"><div><span>业务构成</span><h2>{distribution === 'matters' ? '事项分布' : '办理环节分布'}</h2></div></div>
          {stages && <div className="ww-segmented" role="group" aria-label="分布统计类型"><button type="button" aria-pressed={distribution === 'matters'} onClick={() => setDistribution('matters')}>事项</button><button type="button" aria-pressed={distribution === 'stages'} onClick={() => setDistribution('stages')}>环节</button></div>}
          {selectedDistribution.some(item => item.eventCount > 0) ? <ul className="ww-distribution-bars">{selectedDistribution.filter(item => item.eventCount > 0).slice(0, 8).map(item => <li key={item.key}><div><span title={item.name}>{item.name}</span><b>{number(item.eventCount)}</b></div><i style={width(item.eventCount, Math.max(...selectedDistribution.map(value => value.eventCount), 1))}><b /></i></li>)}</ul> : <Empty hasEvidence={hasEvidence} />}</section></div>
      <WindowWorkloadPeopleTable people={data.people} resetKey={JSON.stringify(data.filters) + '/' + revision} hasEvidence={hasEvidence} onOpenPerson={item => void openPerson(item)} />
      <section className="ww-coverage" aria-label="采集与统计范围"><p><AppIcon name="database" size={17} /><span>仅统计已回流办件。采集日期与办理日期分别保留，较早申请的办件需先回流到本机，才能纳入本期办理量。</span></p>
        <div><span>办理记录待补齐 <b>{number(data.coverage.incompleteCaseCount)}</b> 件</span><span>缺少人员 <b>{number(data.coverage.missingPersonCount)}</b> 条</span><span>缺少实际办理时间 <b>{number(data.coverage.missingTimeCount)}</b> 条</span><span>申请节点 <b>{number(data.coverage.applicationRecordCount ?? 0)}</b> 条</span><span>自动节点 <b>{number(data.coverage.automaticRecordCount)}</b> 条</span>{data.coverage.invalidCaseCount > 0 && <span>办件编号待核对 <b>{number(data.coverage.invalidCaseCount)}</b> 条</span>}{data.coverage.conflictingRecordCount > 0 && <span>记录内容待核对 <b>{number(data.coverage.conflictingRecordCount)}</b> 条</span>}</div>
        <p className="ww-quality-note">上述记录质量为已选事项的全部本地资料；申请节点、自动节点及身份待核对记录不计入工作人员统计。</p>
        {data.coverage.queryRanges.length > 0 && <details className="ww-source-coverage"><summary>查看各事项的采集范围与空档</summary><p className="ww-quality-note">合并历次成功任务的实际查询区间；缺项区间和区间空档分别保留。此处为采集日期，不代表办理日期已完整覆盖。</p><div className="ww-table-scroll" role="region" aria-label="各事项采集日期范围" tabIndex={0}><table><thead><tr><th>来源系统</th><th>业务事项</th><th>采集日期口径</th><th>开始日期</th><th>截止日期</th><th>采集情况</th></tr></thead><tbody>{data.coverage.queryRanges.map((item, index) => <tr key={item.systemId + '/' + item.matterId + '/' + index}><td>{item.systemId === 'guangdong-hrss' ? '广东人社 · 街道办' : '深圳一体化'}</td><td>{item.matterName}</td><td>{item.dateBasis || '未记录'}</td><td>{item.startDate || '未记录'}</td><td>{item.endDate || '未记录'}</td><td><span className={`ww-range-state ${item.partial ? 'partial' : ''}`}>{item.partial ? '有缺项' : item.startDate && item.endDate ? '区间已查询' : '范围未记录'}</span></td></tr>)}{data.coverage.queryGaps?.map((item, index) => <tr key={'gap-' + index}><td>{item.systemId === 'guangdong-hrss' ? '广东人社 · 街道办' : '深圳一体化'}</td><td>{item.matterName}</td><td>{item.dateBasis || '未记录'}</td><td>{item.startDate}</td><td>{item.endDate}</td><td><span className="ww-range-state partial">区间空档</span></td></tr>)}</tbody></table></div></details>}
      </section>
      <footer className="ww-footer"><span>同一办件可由多人办理，人员办件数之和可能大于总办件数。办理记录按原值展示。</span><span>统计于 {stamp(data.generatedAt)}</span></footer>
    </>}
    {person && !accessBlocked && !scopeChanged && <Modal onClose={closeDetail} labelledBy="ww-person-title" className="ww-detail" backdropClassName="ww-detail-backdrop"><header className="ww-detail-header"><div><span className="ww-eyebrow">人员办件明细</span><h2 id="ww-person-title">{person.name}</h2><p>{person.organization || '机构未提供'} · {person.systemName}</p></div><button type="button" className="secondary" aria-label="关闭人员办件明细" onClick={closeDetail}><AppIcon name="close" size={18} /></button></header>
      {detailLoading && <p className="ww-detail-message" role="status">正在读取此人员的本地办件…</p>}{detailError && <p className="ww-notice error" role="alert">{detailError}<button type="button" className="link-button" onClick={() => void openPerson(person)}>重试</button></p>}
      {detail && <WindowWorkloadPersonDetails data={detail} />}</Modal>}
  </section>;
}

function Empty({ hasEvidence }: { hasEvidence: boolean }) { return <div className="ww-empty"><AppIcon name="document" size={27} /><strong>{hasEvidence ? '所选期间暂无可统计的人员办理记录' : '等待首次回流'}</strong><span>{hasEvidence ? '可调整办理日期、来源系统或人员范围。' : '完成已授权业务回流后，这里会显示本机统计。'}</span></div>; }

export function windowWorkloadPeoplePage(people: WindowWorkloadData['people'], page: number, pageSize: number, search = '') {
  const size = [20, 50, 100].includes(pageSize) ? pageSize : 20;
  const query = search.trim().toLocaleLowerCase('zh-CN');
  const filtered = query ? people.filter(person => (person.name + ' ' + person.organization).toLocaleLowerCase('zh-CN').includes(query)) : people;
  const pageCount = Math.max(1, Math.ceil(filtered.length / size));
  const current = Math.min(pageCount, Math.max(1, Number.isFinite(page) ? Math.floor(page) : 1));
  const start = (current - 1) * size;
  return { rows: filtered.slice(start, start + size), total: filtered.length, pageCount, page: current,
    start: filtered.length ? start + 1 : 0, end: Math.min(start + size, filtered.length) };
}

export function WindowWorkloadPeopleTable({ people, hasEvidence, onOpenPerson, resetKey }: {
  people: WindowWorkloadData['people']; hasEvidence: boolean; onOpenPerson(person: WindowWorkloadData['people'][number]): void; resetKey?: string;
}) {
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(20), [search, setSearch] = useState('');
  const resetScope = resetKey ?? people;
  const [source, setSource] = useState(resetScope);
  useEffect(() => { setPage(1); setSource(resetScope); }, [resetScope]);
  const result = useMemo(() => windowWorkloadPeoplePage(people, source === resetScope ? page : 1, pageSize, search), [people, source, resetScope, page, pageSize, search]);
  return <section className="ww-panel ww-people"><div className="ww-panel-title"><div><span>可核对的业务明细</span><h2>人员汇总</h2></div><small>{number(people.length)} 人 · 点击查看办件和办理过程</small></div>
    <div className="ww-people-toolbar"><label><AppIcon name="search" size={17} /><input type="search" aria-label="搜索人员姓名或机构" placeholder="搜索姓名或机构" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} /></label><span>此处搜索和翻页仅影响人员表，概览、排行与导出仍按全部筛选结果统计。</span></div>
    <div className="ww-table-scroll" role="region" tabIndex={0} aria-label="窗口人员汇总"><table><thead><tr><th>办理人员</th><th>所属机构</th><th>来源系统</th><th>涉及办件</th><th>办理次数</th><th>受理次数</th><th>审核审批</th><th>最近办理</th><th>明细</th></tr></thead><tbody>{result.rows.map(item => <tr key={item.key}><th scope="row">{item.name}</th><td>{item.organization || '—'}</td><td>{item.systemName}</td><td>{number(item.caseCount)}</td><td>{number(item.eventCount)}</td><td>{number(item.acceptanceCount)}</td><td>{number(item.reviewCount)}</td><td>{item.lastHandledAt || '—'}</td><td><button type="button" className="link-button" onClick={() => onOpenPerson(item)}>查看办件</button></td></tr>)}{!result.rows.length && <tr><td colSpan={9}>{search ? <p className="ww-empty">没有匹配的人员，请调整姓名或机构关键词。</p> : <Empty hasEvidence={hasEvidence} />}</td></tr>}</tbody></table></div>
    <nav className="ww-pagination" aria-label="人员汇总分页"><span aria-live="polite">第 {number(result.start)}–{number(result.end)} 人，共 {number(result.total)} 人</span><label>每页<select aria-label="人员表每页条数" value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(1); }}>{[20, 50, 100].map(size => <option key={size} value={size}>{size} 人</option>)}</select></label><div><button type="button" aria-label="人员表上一页" disabled={result.page <= 1} onClick={() => setPage(result.page - 1)}>上一页</button><span>{result.page} / {result.pageCount}</span><button type="button" aria-label="人员表下一页" disabled={result.page >= result.pageCount} onClick={() => setPage(result.page + 1)}>下一页</button></div></nav>
  </section>;
}

function DailyTrend({ daily, hasEvidence }: { daily: WindowWorkloadData['daily']; hasEvidence: boolean }) {
  if (!daily.some(day => day.eventCount > 0)) return <Empty hasEvidence={hasEvidence} />;
  const max = Math.max(...daily.map(day => Math.max(day.hrssCount, day.shenzhenCount)), 1);
  const x = (index: number) => daily.length > 1 ? 30 + index / (daily.length - 1) * 540 : 300;
  const y = (count: number) => 132 - count / max * 112;
  const point = (key: 'hrssCount' | 'shenzhenCount') => daily.map((day, index) => `${x(index)},${y(day[key])}`).join(' ');
  const labelIndices = [...new Set([0, Math.floor((daily.length - 1) / 2), daily.length - 1])];
  return <div className="ww-trend-body"><svg viewBox="0 0 600 160" role="img" aria-label={`每日办理次数趋势，广东人社 ${number(daily.reduce((sum, day) => sum + day.hrssCount, 0))} 次，深圳一体化 ${number(daily.reduce((sum, day) => sum + day.shenzhenCount, 0))} 次`}><line className="ww-grid-line" x1="30" y1="20" x2="570" y2="20" /><line className="ww-grid-line" x1="30" y1="76" x2="570" y2="76" /><line className="ww-grid-line" x1="30" y1="132" x2="570" y2="132" /><text x="1" y="24">{max}</text><text x="9" y="135">0</text><polyline className="ww-series-hrss" points={point('hrssCount')} /><polyline className="ww-series-shenzhen" points={point('shenzhenCount')} />{daily.length === 1 && <><circle className="ww-dot-hrss" cx="300" cy={y(daily[0].hrssCount)} r="3" /><circle className="ww-dot-shenzhen" cx="300" cy={y(daily[0].shenzhenCount)} r="3" /></>}{labelIndices.map(index => <text key={index} x={x(index)} y="155" textAnchor="middle">{daily[index].date.slice(5)}</text>)}</svg><div className="ww-legend"><span><i className="hrss" />广东人社 · 街道办</span><span><i className="shenzhen" />深圳一体化</span></div><p className="ww-trend-note">零值表示本地暂无可统计记录；采集空档见下方范围说明。</p></div>;
}

export const WindowWorkloadPersonDetails = memo(function WindowWorkloadPersonDetails({ data }: { data: WindowWorkloadViewData }) {
  const caseTotal = data.caseTotal ?? data.summary.caseCount ?? data.cases.length, eventTotal = data.eventTotal ?? data.summary.eventCount ?? data.events.length;
  const truncated = data.detailsTruncated || caseTotal > data.cases.length || eventTotal > data.events.length;
  return <div className="ww-person-detail"><p className="ww-detail-count">期间涉及 <b>{number(data.summary.caseCount)}</b> 个办件，办理 <b>{number(data.summary.eventCount)}</b> 次。</p>
    {truncated && <p className="ww-notice" role="status">明细预览最多显示 {number(data.detailLimit ?? 100)} 条；当前展示 {number(data.cases.length)} / {number(caseTotal)} 个办件、{number(data.events.length)} / {number(eventTotal)} 条办理记录。汇总按全部记录统计，完整明细可导出查看。</p>}
    <h3>相关办件</h3><div className="ww-case-list">{data.cases.map(record => <WindowWorkloadCaseDetails key={record.key} record={record} />)}{!data.cases.length && <p className="ww-detail-message">所选期间暂无相关办件。</p>}</div>
    <h3>本期人员办理记录</h3><div className="ww-table-scroll" role="region" aria-label="本期人员办理明细" tabIndex={0}><table><thead><tr><th>办件编号</th><th>事项</th><th>办理人员</th><th>角色</th><th>办理时间</th><th>机构</th><th>办理环节</th><th>操作</th><th>结果</th><th>意见</th></tr></thead><tbody>{data.events.map(event => <tr key={event.key}><td>{event.caseNumber}</td><td>{event.matterName}</td><td>{event.personName}</td><td>{event.role === 'reviewer' ? '审批人' : '操作人'}</td><td>{event.handledAt}</td><td>{event.organization || '—'}</td><td>{event.step || '—'}</td><td>{event.action || '—'}</td><td>{event.result || '—'}</td><td>{event.opinion || '—'}</td></tr>)}{!data.events.length && <tr><td colSpan={10}>所选期间暂无可统计的人员办理记录。</td></tr>}</tbody></table></div>
  </div>;
});

type WorkloadCasePreview = WindowWorkloadViewData['cases'][number];
const WindowWorkloadCaseDetails = memo(function WindowWorkloadCaseDetails({ record }: { record: WorkloadCasePreview }) {
  const [expanded, setExpanded] = useState(false);
  return <details onToggle={event => setExpanded(event.currentTarget.open)}><summary><span><b>{record.caseNumber || '编号未提供'}</b><small>{record.matterName} · {record.systemName}</small></span><span>{record.historyStatus === 'failed' ? '过程待补齐' : record.historyTruncated ? `展示 ${number(record.history.length)} / ${number(record.historyCount)} 条` : `${number(record.historyCount)} 条办理记录`}</span><AppIcon name="chevron" size={15} /></summary>
    <p className="ww-case-note">{record.historyTruncated ? `当前仅展示前 ${number(record.history.length)} 条过程，共 ${number(record.historyCount)} 条，完整内容可从业务台账导出。` : '此处保留办件完整过程，包含其他办理人员和统计期外的记录。'}</p>
    {expanded && <WindowWorkloadHistoryTable record={record} />}
  </details>;
});

export const WindowWorkloadHistoryTable = memo(function WindowWorkloadHistoryTable({ record }: { record: WorkloadCasePreview }) {
  const columns = useMemo(() => handlingColumns(record.systemId, false, record.history), [record.systemId, record.history]);
  return <div className="ww-table-scroll" role="region" aria-label={`${record.caseNumber}完整办理记录`} tabIndex={0}><table><thead><tr>{columns.map(column => <th key={column.key}>{column.label}</th>)}</tr></thead><tbody>{record.history.map((event, index) => <tr key={index}>{columns.map(column => <td key={column.key}>{text(event[column.key])}</td>)}</tr>)}{!record.history.length && <tr><td colSpan={columns.length}>{record.historyStatus === 'skipped-pending' ? '待受理，暂无办理记录' : record.historyStatus === 'failed' ? '办理过程待补齐' : '原系统未返回办理记录'}</td></tr>}</tbody></table></div>;
});
