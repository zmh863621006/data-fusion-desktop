import { useEffect, useMemo, useRef, useState } from 'react';
import type { RentalIntakeData, RentalIntakeField, RentalIntakeGroup, RentalIntakeIssue, RentalIntakeMatterId } from '../../core/rental-intake/types';
import type { RentalImportPreview, RentalIntakeApi, RentalIntakeCreate, RentalIntakeDetail, RentalIntakeJob, RentalIntakePhase, RentalIntakeState, RentalIntakeDraftInput } from '../../core/rental-intake/workflow-types';
import { RENTAL_INTAKE_MATTERS, rentalIntakeGroups, validateRentalIntakeData } from '../../core/rental-intake/schema';
import { AppIcon } from './AppIcon';
import './RentalIntakePage.css';

const PAGE_SIZE = 20;
const timestamp = (value: number) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
const messageFor = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
const corporateFields = [
  ['legalPerson', '法定代表人'], ['certificateNo', '法定代表人证件号码'],
  ['handlerName', '办理人'], ['handlerPhone', '办理人联系电话'], ['handlerID', '办理人证件号码'],
] as const;
export const rentalIntakePhaseLabel = (phase: RentalIntakePhase): string => ({
  queued: '等待执行', running: '正在受理', 'waiting-login': '等待重新登录', 'needs-materials': '等待补充材料',
  'needs-review': '等待核对', accepted: '受理成功', failed: '执行失败', cancelled: '已取消',
  interrupted: '上次执行中断', unknown: '受理结果待核对',
})[phase];
export const rentalIntakeIsActive = (job: Pick<RentalIntakeJob, 'phase'>): boolean => ['queued', 'running'].includes(job.phase);
export const rentalIntakeCanContinue = (job: Pick<RentalIntakeJob, 'phase'>): boolean => ['waiting-login', 'needs-materials', 'needs-review', 'interrupted', 'failed'].includes(job.phase);
export const rentalIntakeCanCancel = (job: Pick<RentalIntakeJob, 'phase'>): boolean => ['queued', 'waiting-login', 'needs-materials', 'needs-review', 'interrupted'].includes(job.phase);

export function rentalIntakeExtraIssues(data: RentalIntakeData, side: '' | 'landlord' | 'tenant', index: number, extra: Record<string, string>): RentalIntakeIssue[] {
  if (!side) return [{ path: 'applicantSide', label: '本次申请主体', message: '请选择本次申请主体' }];
  const party = (side === 'landlord' ? data.landlords : data.tenants)[index];
  if (!party) return [{ path: 'applicantIndex', label: '申请人', message: '请选择有效的申请人' }];
  if (party.type !== '单位') return [];
  return corporateFields.filter(([key]) => !extra[key]?.trim()).map(([key, label]) => ({ path: `baseExtra.${key}`, label, message: '原系统法人基本信息必填，请补充' }));
}

export function RentalIntakeIssueSummary({ issues }: { issues: RentalIntakeIssue[] }) {
  if (!issues.length) return <p className="rental-intake-valid" role="status"><AppIcon name="check" size={17} />必填字段已补齐，请继续核对申请主体及材料。</p>;
  return <div className="rental-intake-issues" role="alert"><strong>有 {issues.length} 项内容需要补充或修正</strong>
    <p>标红字段可在下方直接补填，补齐后才能创建受理任务。</p>
    <ul>{issues.slice(0, 10).map((issue, index) => <li key={`${issue.path}-${index}`}>{issue.label}：{issue.message}</li>)}</ul>
    {issues.length > 10 && <p>其余 {issues.length - 10} 项已在表单中标红。</p>}
  </div>;
}

export function RentalIntakeEditor({ matterId, data, issues, disabled = false, onChange }: {
  matterId: RentalIntakeMatterId; data: RentalIntakeData; issues: RentalIntakeIssue[]; disabled?: boolean; onChange(data: RentalIntakeData): void;
}) {
  const issueMap = new Map(issues.map(issue => [issue.path, issue]));
  const groups = rentalIntakeGroups(matterId);
  function setValue(group: RentalIntakeGroup, index: number, key: string, value: string) {
    if (group.key === 'fields') onChange({ ...data, fields: { ...data.fields, [key]: value } });
    else onChange({ ...data, [group.key]: data[group.key].map((row, rowIndex) => rowIndex === index ? { ...row, [key]: value } : row) });
  }
  function addRow(group: RentalIntakeGroup) {
    if (group.key === 'fields' || data[group.key].length >= 50) return;
    onChange({ ...data, [group.key]: [...data[group.key], Object.fromEntries(group.fields.map(field => [field.key, '']))] });
  }
  function removeRow(group: RentalIntakeGroup, index: number) {
    if (group.key === 'fields' || data[group.key].length <= 1) return;
    onChange({ ...data, [group.key]: data[group.key].filter((_row, rowIndex) => rowIndex !== index) });
  }
  function control(group: RentalIntakeGroup, row: Record<string, string>, index: number, field: RentalIntakeField) {
    const path = group.key === 'fields' ? `fields.${field.key}` : `${group.key}.${index}.${field.key}`;
    const issue = issueMap.get(path), id = `rental-intake-${matterId}-${path.replaceAll('.', '-')}`;
    const props = { id, value: row[field.key] ?? '', disabled, required: true, 'aria-invalid': Boolean(issue), 'aria-describedby': issue ? id + '-issue' : undefined,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setValue(group, index, field.key, event.target.value) };
    const personalOptions = ['身份证', '港澳台通行证', '护照', '他国身份证件'];
    const choices = field.key === 'idType' && row.type && field.options ? field.options.filter(option => row.type === '个人' ? personalOptions.includes(option.value) : !personalOptions.includes(option.value)) : field.options;
    return <label className={`rental-intake-field${issue ? ' has-error' : ''}`} key={field.key} htmlFor={id}><span>{field.label}<span className="rental-required" aria-hidden="true"> *</span></span>
      {field.type === 'select' ? <select {...props}><option value="">请选择</option>{choices?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
        : <input {...props} type={field.type === 'date' ? 'date' : 'text'} inputMode={field.type === 'number' ? 'decimal' : undefined} autoComplete="off" maxLength={2000} />}
      {issue && <small id={id + '-issue'}>{issue.message}</small>}
    </label>;
  }
  return <div className="rental-intake-editor">{groups.map(group => {
    const rows = group.key === 'fields' ? [data.fields] : data[group.key];
    return <section className="rental-intake-group" key={group.key} aria-label={group.label}>
      <header><h3>{group.label}</h3>{group.repeatable && <button type="button" className="text-button" disabled={disabled || rows.length >= 50} onClick={() => addRow(group)}>增加一项</button>}</header>
      {issueMap.has(group.key) && <p className="rental-intake-inline-error">{issueMap.get(group.key)?.message}</p>}
      {rows.map((row, index) => <fieldset key={index} className="rental-intake-row" disabled={disabled}>
        {group.repeatable && <legend>{group.label} · 第 {index + 1} 项</legend>}
        <div className="rental-intake-field-grid">{group.fields.map(field => control(group, row, index, field))}</div>
        {group.repeatable && rows.length > 1 && <button type="button" className="text-button rental-intake-remove" disabled={disabled} onClick={() => removeRow(group, index)}>移除第 {index + 1} 项</button>}
      </fieldset>)}
    </section>;
  })}</div>;
}

export function RentalIntakeSteps({ detail }: { detail: RentalIntakeDetail }) {
  return <ol className="rental-intake-steps" aria-label="受理执行步骤">{detail.steps.map((step, index) => <li key={step.key} className={`rental-step-${step.state}`}>
    <span className="rental-step-number" aria-hidden="true">{step.state === 'done' ? <AppIcon name="check" size={16} /> : index + 1}</span>
    <div><strong>{step.label}</strong><p>{step.message || ({ pending: '等待处理', running: '正在处理', done: '已完成', failed: '需要处理' })[step.state]}</p></div>
  </li>)}</ol>;
}

export function RentalIntakePage({ matterId, sessionStatus, onLogin, compact = false, onOpenWorkspace, api: suppliedApi }: {
  matterId: RentalIntakeMatterId; sessionStatus: string; onLogin(): void; compact?: boolean; onOpenWorkspace?(): void; api?: RentalIntakeApi;
}) {
  const api = suppliedApi ?? (typeof window === 'undefined' ? undefined : (window.desktopApi as typeof window.desktopApi & { rentalIntake?: RentalIntakeApi }).rentalIntake);
  const matterName = RENTAL_INTAKE_MATTERS.find(matter => matter.id === matterId)?.name ?? '房屋租赁受理';
  const [preview, setPreview] = useState<RentalImportPreview | null>(null);
  const [data, setData] = useState<RentalIntakeData | null>(null);
  const [applicantSide, setApplicantSide] = useState<'' | 'landlord' | 'tenant'>('');
  const [applicantIndex, setApplicantIndex] = useState(0);
  const [baseExtra, setBaseExtra] = useState<Record<string, string>>({});
  const [materialsConfirmed, setMaterialsConfirmed] = useState(false);
  const [busy, setBusy] = useState(''), [message, setMessage] = useState('');
  const [list, setList] = useState<RentalIntakeState>({ jobs: [], total: 0 });
  const [listLoading, setListLoading] = useState(true), [listError, setListError] = useState('');
  const [selectedId, setSelectedId] = useState(''), [detail, setDetail] = useState<RentalIntakeDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false), [detailError, setDetailError] = useState('');
  const [page, setPage] = useState(1), [revision, setRevision] = useState(0);
  const [draftReady, setDraftReady] = useState(false), [draftLoading, setDraftLoading] = useState(false);
  const [draftStatus, setDraftStatus] = useState(''), [draftExpiresAt, setDraftExpiresAt] = useState<number | null>(null);
  const draftWrite = useRef(0);
  const pendingDraft = useRef<RentalIntakeDraftInput | null>(null), previewMatter = useRef<RentalIntakeMatterId | null>(null);
  const mounted = useRef(false), actionInFlight = useRef(false), generation = useRef(0), currentMatter = useRef(matterId);
  currentMatter.current = matterId;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  useEffect(() => {
    generation.current++; setPreview(null); setData(null); setApplicantSide(''); setApplicantIndex(0); setBaseExtra({});
    setMaterialsConfirmed(false); setMessage(''); setBusy(''); setPage(1); setSelectedId(''); setDetail(null); setList({ jobs: [], total: 0 });
    setDraftReady(false); setDraftStatus(''); setDraftExpiresAt(null); previewMatter.current = null;
  }, [matterId]);
  useEffect(() => {
    let disposed = false;
    const scope = matterId, version = generation.current;
    if (!api?.restoreDraft) { setDraftReady(true); return; }
    setDraftLoading(true);
    void api.restoreDraft(scope).then(saved => {
      if (disposed || currentMatter.current !== scope || generation.current !== version || !saved) return;
      previewMatter.current = scope;
      setPreview(saved.preview); setData(saved.input.data); setApplicantSide(saved.input.applicantSide);
      setApplicantIndex(saved.input.applicantIndex); setBaseExtra(saved.input.baseExtra); setMaterialsConfirmed(false);
      setDraftExpiresAt(saved.expiresAt); setDraftStatus(`已恢复 ${timestamp(saved.savedAt)} 保存的本机草稿，请重新核对申请主体和材料。`);
    }).catch(cause => { if (!disposed) setDraftStatus(messageFor(cause, '本机草稿暂时无法恢复，可以重新导入申请表。')); })
      .finally(() => { if (!disposed) { setDraftLoading(false); setDraftReady(true); } });
    return () => { disposed = true; };
  }, [api, matterId]);
  useEffect(() => () => {
    const pending = pendingDraft.current;
    if (pending?.matterId === matterId && api?.saveDraft) {
      pendingDraft.current = null;
      void api.saveDraft(pending).catch(() => console.warn('本机受理草稿未能保存，请保留原申请表'));
    }
  }, [api, matterId]);
  useEffect(() => {
    const version = ++draftWrite.current;
    if (!draftReady || !api?.saveDraft || !preview || !data || busy === 'create' || previewMatter.current !== matterId) return;
    const scope = matterId;
    const snapshot: RentalIntakeDraftInput = { matterId: scope, importId: preview.importId, data, applicantSide, applicantIndex, baseExtra };
    pendingDraft.current = snapshot;
    const timer = setTimeout(() => {
      setDraftStatus('正在保护本机草稿…');
      void api.saveDraft(snapshot)
        .then(saved => { if (mounted.current && currentMatter.current === scope && draftWrite.current === version) {
          if (pendingDraft.current === snapshot) pendingDraft.current = null;
          setDraftExpiresAt(saved.expiresAt); setDraftStatus(`本机草稿已加密保存 · ${timestamp(saved.savedAt)}`);
        } }).catch(cause => { if (mounted.current && currentMatter.current === scope && draftWrite.current === version)
          setDraftStatus(messageFor(cause, '本机草稿未能保存，请保留原申请表。')); });
    }, 500);
    return () => { clearTimeout(timer); if (draftWrite.current === version) draftWrite.current++; };
  }, [api, matterId, draftReady, preview, data, applicantSide, applicantIndex, baseExtra, busy]);
  useEffect(() => {
    let disposed = false, active = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setListLoading(true); setListError('');
    const refresh = async () => {
      if (!api) { if (!disposed) { setListLoading(false); setListError('受理模块尚未就绪，请重新打开应用。'); } return; }
      try {
        const result = await api.state(matterId, compact ? 1 : page);
        if (disposed) return;
        if (result.jobs.some(job => job.matterId !== matterId)) throw new Error('任务列表与当前事项不匹配');
        setList(result); setListError(''); setListLoading(false);
        setSelectedId(id => id || result.jobs[0]?.id || '');
        active = result.jobs.some(rentalIntakeIsActive);
      } catch (error) { if (disposed) return; setListError(messageFor(error, '暂时无法读取任务列表')); setListLoading(false); }
      if (!disposed && active) timer = setTimeout(() => { void refresh(); }, 2500);
    };
    void refresh(); return () => { disposed = true; if (timer) clearTimeout(timer); };
  }, [api, matterId, page, compact, revision]);
  useEffect(() => {
    let disposed = false, active = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setDetail(null); setDetailError('');
    if (!api || !selectedId) return;
    setDetailLoading(true);
    const refresh = async () => {
      try {
        const result = await api.detail(selectedId);
        if (disposed) return;
        if (result.job.id !== selectedId || result.job.matterId !== matterId) throw new Error('任务结果与当前选择不匹配');
        setDetail(result); setDetailLoading(false); setDetailError(''); active = rentalIntakeIsActive(result.job);
      } catch (error) { if (disposed) return; setDetailLoading(false); setDetailError(messageFor(error, '暂时无法读取任务明细')); }
      if (!disposed && active) timer = setTimeout(() => { void refresh(); }, 2500);
    };
    void refresh(); return () => { disposed = true; if (timer) clearTimeout(timer); };
  }, [api, selectedId, matterId, revision]);

  async function perform(action: string, operation: (api: RentalIntakeApi, current: () => boolean) => Promise<void>) {
    if (!api || actionInFlight.current) return;
    actionInFlight.current = true;
    const scope = matterId, version = ++generation.current;
    const current = () => mounted.current && currentMatter.current === scope && generation.current === version;
    setBusy(action); setMessage('');
    try { await operation(api, current); }
    catch (error) { if (current()) setMessage(messageFor(error, '操作未完成，请查看原系统后重试。')); }
    finally { actionInFlight.current = false; if (current()) setBusy(''); }
  }
  const issues = useMemo(() => data ? validateRentalIntakeData(matterId, data) : [], [matterId, data]);
  const extraIssues = useMemo(() => data ? rentalIntakeExtraIssues(data, applicantSide, applicantIndex, baseExtra) : [], [data, applicantSide, applicantIndex, baseExtra]);
  const parties = data && applicantSide ? applicantSide === 'landlord' ? data.landlords : data.tenants : [];
  const party = parties[applicantIndex];
  const company = party?.type === '单位';
  const canCreate = Boolean(api && preview && data && !issues.length && !extraIssues.length && materialsConfirmed && sessionStatus === 'authenticated' && !busy);
  function importWord() {
    void perform('import', async (client, current) => {
      const result = await client.importWord(matterId);
      if (!current() || !result) return;
      previewMatter.current = matterId;
      setPreview(result); setData(result.data); setApplicantSide(''); setApplicantIndex(0); setBaseExtra({}); setMaterialsConfirmed(false);
      setMessage(result.issues.length ? `已读取申请表，发现 ${result.issues.length} 项内容需要补充或修正。` : '已读取申请表，请核对内容、选择申请主体并确认材料。');
    });
  }
  function createTask() {
    if (!canCreate || !preview || !data || !applicantSide) return;
    const input: RentalIntakeCreate = { matterId, importId: preview.importId, data, applicantSide, applicantIndex, baseExtra, materialsConfirmed };
    void perform('create', async (client, current) => {
      const job = await client.create(input); if (!current()) return;
      pendingDraft.current = null; previewMatter.current = null;
      setPreview(null); setData(null); setMaterialsConfirmed(false); setDraftExpiresAt(null); setDraftStatus('任务已创建，对应草稿已清除。'); setSelectedId(job.id); setPage(1); setRevision(value => value + 1);
      setMessage('受理任务已创建，可以在下方查看执行进度。');
    });
  }
  function taskAction(action: 'cancel' | 'continue' | 'reconcile', id: string) {
    void perform(`${action}:${id}`, async (client, current) => {
      const job = await client[action](id); if (!current()) return;
      setSelectedId(job.id); setRevision(value => value + 1);
      setMessage(action === 'cancel' ? '任务已停止。已提交的操作仍须以原系统结果为准。' : action === 'reconcile' ? '已核对原系统受理结果，请查看任务状态。' : '已继续处理原任务，请查看执行进度。');
    });
  }
  const visibleDetail = detail?.job.id === selectedId && detail.job.matterId === matterId ? detail : null;
  const selectedJob = visibleDetail?.job ?? list.jobs.find(job => job.id === selectedId);
  return <section className={`rental-intake-page${compact ? ' rental-intake-compact' : ''}`} aria-label={`${matterName}自动受理`}>
    <section className="panel rental-intake-create-panel">
      <header className="rental-intake-heading"><div><span className="rental-intake-eyebrow">街道办 · 办件辅助</span><h2>{matterName}</h2><p>导入填写好的申请表，补齐资料后创建一条顺序执行的受理任务。</p></div>{compact && onOpenWorkspace && <button type="button" className="text-button" onClick={onOpenWorkspace}>全部任务<AppIcon name="chevron" size={15} /></button>}</header>
      <ol className="rental-intake-flow" aria-label="申请表办理流程"><li><b>1</b>导入 Word</li><li><b>2</b>校验与补填</li><li><b>3</b>确认材料</li><li><b>4</b>自动受理</li></ol>
      <div className="rental-intake-upload"><div><h3>申请表</h3><p>支持 .doc、.docx。文档中的所有适用业务字段均为必填，识别结果可直接修改。</p></div><button type="button" className="secondary" disabled={!api || Boolean(busy) || draftLoading} onClick={importWord}><AppIcon name="upload" size={17} />{busy === 'import' ? '正在读取…' : preview ? '重新导入 Word' : '导入 Word'}</button></div>
      <p className="rental-intake-draft-notice" role="status">{draftLoading ? '正在检查本机草稿…' : draftStatus || '补填内容会在本机加密保存24小时，重新打开后可恢复；不会自动提交受理。'}{draftExpiresAt && ` · 有效至 ${timestamp(draftExpiresAt)}`}</p>
      {message && <p className="rental-intake-message" role="status">{message}</p>}
      {preview && data && <>
        <div className="rental-intake-file"><AppIcon name="document" size={18} /><strong>{preview.fileName}</strong></div>
        <RentalIntakeIssueSummary issues={issues} />
        {preview.warnings.length > 0 && <details className="rental-intake-warnings" open><summary>文档识别说明</summary><ul>{preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
        <RentalIntakeEditor matterId={matterId} data={data} issues={issues} disabled={Boolean(busy)} onChange={next => { setData(next); setMaterialsConfirmed(false); }} />
        <section className="rental-intake-applicant" aria-label="本次申请主体"><h3>本次申请主体</h3><p>选择本次办理的申请人，用于原系统上方的基本信息。</p>
          <div className="rental-intake-field-grid"><label className="rental-intake-field"><span>申请方<span className="rental-required"> *</span></span><select disabled={Boolean(busy)} value={applicantSide} onChange={event => { setApplicantSide(event.target.value as typeof applicantSide); setApplicantIndex(0); setBaseExtra({}); setMaterialsConfirmed(false); }}><option value="">请选择申请方</option><option value="landlord">出租方</option><option value="tenant">承租方</option></select></label>
            <label className="rental-intake-field"><span>申请人<span className="rental-required"> *</span></span><select disabled={Boolean(busy) || !applicantSide} value={applicantSide ? String(applicantIndex) : ''} onChange={event => { setApplicantIndex(Number(event.target.value)); setBaseExtra({}); setMaterialsConfirmed(false); }}><option value="" disabled>请选择申请人</option>{parties.map((row, index) => <option key={index} value={index}>第 {index + 1} 项 · {row.name || '姓名／单位名称待补充'}</option>)}</select></label>
          </div>
          {company && <><h4>法人基本信息补充</h4><div className="rental-intake-field-grid">{corporateFields.map(([key, label]) => <label className={`rental-intake-field${!baseExtra[key]?.trim() ? ' has-error' : ''}`} key={key}><span>{label}<span className="rental-required"> *</span></span><input disabled={Boolean(busy)} autoComplete="off" maxLength={200} value={baseExtra[key] ?? ''} aria-invalid={!baseExtra[key]?.trim()} onChange={event => { setBaseExtra(current => ({ ...current, [key]: event.target.value })); setMaterialsConfirmed(false); }} />{!baseExtra[key]?.trim() && <small>原系统必填，请补充</small>}</label>)}</div></>}
          {extraIssues.length > 0 && <p className="rental-intake-inline-error" role="status">{extraIssues[0].label}：{extraIssues[0].message}</p>}
        </section>
        <div className="rental-intake-materials"><label><input type="checkbox" checked={materialsConfirmed} disabled={Boolean(busy) || issues.length > 0 || extraIssues.length > 0} onChange={event => setMaterialsConfirmed(event.target.checked)} /><span>已核对申请资料，并已按原系统要求准备和确认电子／纸质材料。</span></label><p>签章文字不能代替签字或盖章材料。材料是否齐全仍须通过原系统校验。</p></div>
      </>}
      <div className="rental-intake-create-actions"><button type="button" className="primary" disabled={!canCreate} onClick={createTask}>{busy === 'create' ? '正在创建任务…' : '创建并执行受理任务'}</button>{sessionStatus === 'authenticated' ? <span className="rental-intake-session"><AppIcon name="check" size={16} />原系统已登录</span> : <><span className="rental-intake-session">执行前请先完成原系统登录</span><button type="button" className="text-button" disabled={Boolean(busy)} onClick={onLogin}>登录一窗综合<AppIcon name="arrow" size={16} /></button></>}</div>
    </section>
    <section className="panel rental-intake-jobs" aria-label="受理任务列表"><header className="rental-intake-heading"><div><h3>{compact ? '最近受理任务' : '受理任务'}</h3><p>一份申请表对应一条任务，执行记录保存在本机。</p></div><button type="button" className="text-button" disabled={Boolean(busy)} onClick={() => setRevision(value => value + 1)}><AppIcon name="refresh" size={16} />刷新</button></header>
      {listError && <p className="rental-intake-message" role="alert">{listError}</p>}
      <div className="rental-intake-table-scroll"><table><thead><tr><th>申请人／文档</th><th>房屋地址</th><th>状态</th><th>受理编号</th><th>创建时间</th><th>操作</th></tr></thead><tbody>{(compact ? list.jobs.slice(0, 3) : list.jobs).map(job => <tr key={job.id} className={job.id === selectedId ? 'is-selected' : ''}><td><strong>{job.applicant || '—'}</strong><span className="rental-intake-secondary">{job.fileName}</span></td><td className="rental-intake-address">{job.address || '—'}</td><td><span className={`rental-intake-status rental-intake-${job.phase}`}>{rentalIntakePhaseLabel(job.phase)}</span></td><td>{job.receiveNumber || '—'}</td><td>{timestamp(job.createdAt)}</td><td><button type="button" className="link-button" onClick={() => setSelectedId(job.id)}>查看详情</button></td></tr>)}{!list.jobs.length && <tr><td colSpan={6} className="rental-intake-empty">{listLoading ? '正在读取受理任务…' : '暂无受理任务，导入申请表后即可创建。'}</td></tr>}</tbody></table></div>
      {!compact && list.total > PAGE_SIZE && <div className="rental-intake-pagination"><span>共 {list.total} 条 · 第 {page}/{Math.max(1, Math.ceil(list.total / PAGE_SIZE))} 页</span><button type="button" className="secondary" disabled={page <= 1 || listLoading} onClick={() => { setPage(value => value - 1); setSelectedId(''); }}>上一页</button><button type="button" className="secondary" disabled={page * PAGE_SIZE >= list.total || listLoading} onClick={() => { setPage(value => value + 1); setSelectedId(''); }}>下一页</button></div>}
    </section>
    {selectedId && <section className="panel rental-intake-detail" aria-label="受理执行明细"><header className="rental-intake-heading"><div><h3>执行明细</h3>{selectedJob && <p>{selectedJob.applicant} · {rentalIntakePhaseLabel(selectedJob.phase)}{selectedJob.receiveNumber ? ` · 受理编号 ${selectedJob.receiveNumber}` : ''}</p>}</div><div className="rental-intake-button-row">{selectedJob?.phase === 'unknown' && <button type="button" className="secondary" disabled={Boolean(busy) || sessionStatus !== 'authenticated'} onClick={() => taskAction('reconcile', selectedId)}>核对受理结果</button>}{selectedJob && rentalIntakeCanContinue(selectedJob) && <button type="button" className="secondary" disabled={Boolean(busy) || sessionStatus !== 'authenticated'} onClick={() => taskAction('continue', selectedId)}>继续处理</button>}{selectedJob && rentalIntakeCanCancel(selectedJob) && <button type="button" className="text-button" disabled={Boolean(busy)} onClick={() => taskAction('cancel', selectedId)}>取消任务</button>}</div></header>
      {detailError && <p className="rental-intake-message" role="alert">{detailError}</p>}{selectedJob?.error && <p className="rental-intake-message" role="status">{selectedJob.error}</p>}
      {selectedJob?.phase === 'waiting-login' && <div className="rental-intake-login"><p>原系统会话已失效，请重新登录后继续处理。</p><button type="button" className="secondary" onClick={onLogin}>重新登录</button></div>}
      {selectedJob?.phase === 'unknown' && <p className="rental-intake-outcome-note">上次提交结果尚未确认。请核对原系统办件状态，确认前不会再次提交受理。</p>}
      {detailLoading && !visibleDetail && <p className="rental-intake-empty">正在读取执行步骤…</p>}{visibleDetail && <RentalIntakeSteps detail={visibleDetail} />}
    </section>}
  </section>;
}
