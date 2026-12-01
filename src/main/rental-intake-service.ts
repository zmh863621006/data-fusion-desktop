import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { DatabaseDriver } from '../core/storage/database';
import { TaskPausedError, type TaskEngine, type TaskContext, type RuntimeTask } from '../core/tasks/engine';
import { isRentalIntakeMatter, normalizeRentalIntakeData, validateRentalIntakeData, RENTAL_INTAKE_MATTERS, RENTAL_INTAKE_SYSTEM_ID } from '../core/rental-intake/schema';
import type { RentalIntakeMatterId } from '../core/rental-intake/types';
import { parseRentalWord } from '../core/rental-intake/word';
import type { RentalImportPreview, RentalIntakeCreate, RentalIntakeJob, RentalIntakePhase, RentalIntakeStep,
  RentalIntakeDraft, RentalIntakeDraftInput, RentalIntakeDraftStore } from '../core/rental-intake/workflow-types';
import type { RentalIntakeSource, RentalIntakeSourceState } from './rental-intake-source';

interface StoredJob {
  id: string; matter_id: RentalIntakeMatterId; file_name: string; input_json: string; phase: RentalIntakePhase;
  receive_number: string | null; error: string | null; created_at: number; updated_at: number;
  steps_json: string; fingerprint: string | null; intent_at: number | null; task_id: string | null;
}
interface Options {
  database: DatabaseDriver; tasks: TaskEngine; source: Pick<RentalIntakeSource, 'inspect' | 'fill' | 'submit' | 'reconcile'>;
  authorize(matterId: RentalIntakeMatterId): Promise<unknown>;
  session(): Promise<{ status: string }>;
  businessOperation<T>(operation: () => Promise<T>): Promise<T>;
  draftStore?: RentalIntakeDraftStore;
}
const active = ['queued', 'running', 'waiting-login'];
const stepDefinitions = [
  ['source', '核对账号与受理事项'], ['fill', '填写基本信息与业务表单'],
  ['validate', '核对字段与材料'], ['submit', '提交受理'], ['result', '确认受理结果'],
];
const initialSteps = (): RentalIntakeStep[] => stepDefinitions.map(([key, label]) => ({ key, label, state: 'pending', message: '' }));
function matter(value: unknown): RentalIntakeMatterId {
  if (typeof value !== 'string' || !isRentalIntakeMatter(value)) throw new Error('受理业务事项无效');
  return value as RentalIntakeMatterId;
}
const dto = (row: StoredJob): RentalIntakeJob => {
  const input = JSON.parse(row.input_json) as RentalIntakeCreate;
  const parties = input.applicantSide === 'landlord' ? input.data.landlords : input.data.tenants;
  return { id: row.id, matterId: row.matter_id, fileName: row.file_name, applicant: parties[input.applicantIndex]?.name ?? '',
    address: input.data.fields.address, phase: row.phase, receiveNumber: row.receive_number, error: row.error,
    createdAt: row.created_at, updatedAt: row.updated_at };
};

/** A native-owned journal: receipt submission is never retried without a confirmed outcome. */
export class RentalIntakeService {
  private imports = new Map<string, { matterId: RentalIntakeMatterId; preview: RentalImportPreview; expires: number }>();
  private tail: Promise<unknown> = Promise.resolve();
  private completions = new Map<string, Promise<RuntimeTask>>();
  private stopped = false;
  constructor(private readonly options: Options) {}

  async initialize(): Promise<void> {
    await this.options.database.exec(`CREATE TABLE IF NOT EXISTS rental_intake_jobs(
      id TEXT PRIMARY KEY,matter_id TEXT NOT NULL,file_name TEXT NOT NULL,input_json TEXT NOT NULL,
      phase TEXT NOT NULL,receive_number TEXT,error TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
      steps_json TEXT NOT NULL,fingerprint TEXT,intent_at INTEGER,task_id TEXT);
      CREATE INDEX IF NOT EXISTS rental_intake_matter ON rental_intake_jobs(matter_id,created_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS rental_intake_source_draft ON rental_intake_jobs(fingerprint) WHERE fingerprint IS NOT NULL AND phase!='cancelled';`);
    await this.options.database.run(`UPDATE rental_intake_jobs SET phase=CASE WHEN intent_at IS NULL THEN 'interrupted' ELSE 'unknown' END,
      error=CASE WHEN intent_at IS NULL THEN '上次任务被中断，请核对原系统草稿后继续' ELSE '上次提交被中断，请先核对受理结果' END,updated_at=?
      WHERE phase IN ('queued','running','waiting-login')`, [Date.now()]);
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work); this.tail = next.catch(() => undefined); return next;
  }
  async importWord(matterInput: unknown, bytes: Buffer, fileName: string): Promise<RentalImportPreview> {
    const id = matter(matterInput); await this.options.authorize(id);
    const parsed = await parseRentalWord(bytes, fileName, id);
    const preview: RentalImportPreview = { ...parsed, importId: randomUUID(), fileName: basename(fileName) };
    for (const [key, value] of this.imports) if (value.expires < Date.now()) this.imports.delete(key);
    if (this.imports.size >= 8) this.imports.delete(this.imports.keys().next().value!);
    this.imports.set(preview.importId, { matterId: id, preview, expires: Date.now() + 60 * 60_000 });
    return structuredClone(preview);
  }
  async restoreDraft(matterInput: unknown): Promise<RentalIntakeDraft | null> {
    const id = matter(matterInput); await this.options.authorize(id);
    const saved = await this.options.draftStore?.load(id);
    if (!saved) return null;
    if (saved.version !== 1 || saved.matterId !== id || !Number.isSafeInteger(saved.expiresAt) || saved.expiresAt <= Date.now()) {
      await this.options.draftStore?.clear(id); return null;
    }
    const data = normalizeRentalIntakeData(id, saved.input.data);
    const input = this.draftFields({ ...saved.input, matterId: id, importId: '' });
    const preview: RentalImportPreview = { importId: randomUUID(), fileName: basename(saved.preview.fileName), data,
      issues: validateRentalIntakeData(id, data), warnings: Array.isArray(saved.preview.warnings) ? saved.preview.warnings.filter(x => typeof x === 'string').slice(0,100) : [] };
    for (const [key, value] of this.imports) if (value.expires < Date.now()) this.imports.delete(key);
    if (this.imports.size >= 8) this.imports.delete(this.imports.keys().next().value!);
    this.imports.set(preview.importId, { matterId: id, preview, expires: Date.now() + 60 * 60_000 });
    return { preview: structuredClone(preview), input: { ...input, data }, savedAt: saved.savedAt, expiresAt: saved.expiresAt };
  }
  private draftFields(value: RentalIntakeDraftInput): Omit<RentalIntakeDraftInput, 'matterId' | 'importId'> {
    const id = matter(value.matterId), data = normalizeRentalIntakeData(id, value.data);
    if (!['','landlord','tenant'].includes(value.applicantSide) || !Number.isSafeInteger(value.applicantIndex)
      || value.applicantIndex < 0 || value.applicantIndex > 49) throw new Error('申请主体草稿格式无效');
    if (!value.baseExtra || typeof value.baseExtra !== 'object' || Array.isArray(value.baseExtra)) throw new Error('申请人补充信息草稿无效');
    const baseExtra: Record<string,string> = {};
    for (const [key, text] of Object.entries(value.baseExtra)) {
      if (!['legalPerson','certificateNo','handlerName','handlerPhone','handlerID'].includes(key)
        || typeof text !== 'string' || text.length > 500 || /[\x00-\x08\x0e-\x1f]/.test(text)) throw new Error('申请人补充信息草稿无效');
      baseExtra[key] = text;
    }
    return { data, applicantSide: value.applicantSide, applicantIndex: value.applicantIndex, baseExtra };
  }
  saveDraft(input: unknown): Promise<{ savedAt: number; expiresAt: number }> {
    return this.serial(async () => {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('申请表草稿格式无效');
      const value = input as RentalIntakeDraftInput;
      const id = matter(value?.matterId); await this.options.authorize(id);
      if (!this.options.draftStore) throw new Error('本机草稿保护尚未就绪');
      const imported = this.imports.get(value.importId);
      if (!imported || imported.matterId !== id) throw new Error('导入记录不存在，请重新导入申请表');
      const draftInput = this.draftFields(value), savedAt = Date.now(), expiresAt = savedAt + 24 * 60 * 60_000;
      await this.options.draftStore.save(id, { version: 1, matterId: id, preview: { fileName: imported.preview.fileName,
        data: draftInput.data, issues: validateRentalIntakeData(id,draftInput.data), warnings: imported.preview.warnings }, input: draftInput, savedAt, expiresAt });
      // Only a native-owned import can refresh the short-lived execution capability.
      imported.expires = savedAt + 60 * 60_000;
      return { savedAt, expiresAt };
    });
  }
  async clearDraft(matterInput: unknown): Promise<void> {
    const id = matter(matterInput); await this.options.authorize(id); await this.options.draftStore?.clear(id);
  }
  private normalize(value: unknown): RentalIntakeCreate {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('受理任务参数无效');
    const input = value as RentalIntakeCreate;
    if (Object.keys(input).some(key => !['matterId','importId','data','applicantSide','applicantIndex','baseExtra','materialsConfirmed'].includes(key))) throw new Error('受理任务包含未知参数');
    const id = matter(input.matterId), data = normalizeRentalIntakeData(id, input.data);
    const issues = validateRentalIntakeData(id, data);
    if (issues.length) throw new Error(`请先补齐或修正字段：${issues.slice(0, 5).map(issue => issue.label).join('、')}`);
    if (!['landlord','tenant'].includes(input.applicantSide) || !Number.isSafeInteger(input.applicantIndex) || input.applicantIndex < 0) throw new Error('请选择本次申请主体');
    const party = (input.applicantSide === 'landlord' ? data.landlords : data.tenants)[input.applicantIndex];
    if (!party) throw new Error('所选申请主体不存在');
    if (input.materialsConfirmed !== true) throw new Error('请先确认本次受理所需材料');
    if (!input.baseExtra || typeof input.baseExtra !== 'object' || Array.isArray(input.baseExtra)) throw new Error('申请人补充信息无效');
    const baseExtra: Record<string, string> = {};
    const allowed = ['legalPerson','certificateNo','handlerName','handlerPhone','handlerID'];
    for (const [key, val] of Object.entries(input.baseExtra)) {
      if (!allowed.includes(key) || typeof val !== 'string' || val.length > 500 || /[\x00-\x08\x0e-\x1f]/.test(val)) throw new Error('申请人补充信息格式无效');
      baseExtra[key] = val.trim();
    }
    if (party.type === '单位' && allowed.some(key => !baseExtra[key])) throw new Error('请补齐法人、法定代表人证件和办理人信息');
    if (typeof input.importId !== 'string') throw new Error('请先导入申请表');
    return { matterId: id, importId: input.importId, data, applicantSide: input.applicantSide,
      applicantIndex: input.applicantIndex, baseExtra, materialsConfirmed: true };
  }
  create(value: unknown): Promise<RentalIntakeJob> {
    return this.serial(async () => {
      const input = this.normalize(value); await this.options.authorize(input.matterId);
      const imported = this.imports.get(input.importId);
      if (!imported || imported.matterId !== input.matterId || imported.expires < Date.now()) throw new Error('导入记录已过期或不属于当前事项，请重新导入');
      if ((await this.options.session()).status !== 'authenticated') throw new Error('请先登录一窗综合系统');
      if (this.stopped) throw new Error('应用正在退出');
      const id = randomUUID(), now = Date.now();
      await this.options.database.run(`INSERT INTO rental_intake_jobs(id,matter_id,file_name,input_json,phase,created_at,updated_at,steps_json)
        VALUES(?,?,?,?,'queued',?,?,?)`, [id, input.matterId, imported.preview.fileName, JSON.stringify(input), now, now, JSON.stringify(initialSteps())]);
      this.imports.delete(input.importId);
      await this.enqueue(id);
      await this.options.draftStore?.clear(input.matterId).catch(() => console.warn('本机受理草稿清理未完成'));
      return dto(await this.raw(id));
    });
  }
  private async raw(id: string): Promise<StoredJob> {
    const row = await this.options.database.get<StoredJob>('SELECT * FROM rental_intake_jobs WHERE id=?', [id]);
    if (!row) throw new Error('受理任务不存在'); return row;
  }
  private async phase(id: string, phase: RentalIntakePhase, error: string | null = null): Promise<void> {
    await this.options.database.run('UPDATE rental_intake_jobs SET phase=?,error=?,updated_at=? WHERE id=?', [phase, error, Date.now(), id]);
  }
  private async step(id: string, key: string, state: RentalIntakeStep['state'], message = ''): Promise<void> {
    const row = await this.raw(id), steps = JSON.parse(row.steps_json) as RentalIntakeStep[];
    const item = steps.find(s => s.key === key); if (item) { item.state = state; item.message = message; }
    await this.options.database.run('UPDATE rental_intake_jobs SET steps_json=?,updated_at=? WHERE id=?', [JSON.stringify(steps), Date.now(), id]);
  }
  async state(matterInput: unknown, page = 1) {
    const id = matter(matterInput); await this.options.authorize(id);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) throw new Error('页码无效');
    const jobs = await this.options.database.all<StoredJob>('SELECT * FROM rental_intake_jobs WHERE matter_id=? ORDER BY created_at DESC,id DESC LIMIT 20 OFFSET ?', [id, (page-1)*20]);
    const total = await this.options.database.get<{n:number}>('SELECT COUNT(*) n FROM rental_intake_jobs WHERE matter_id=?', [id]);
    return { jobs: jobs.map(dto), total: total?.n ?? 0 };
  }
  async detail(id: string) {
    const row = await this.raw(id); await this.options.authorize(row.matter_id);
    return { job: dto(row), data: (JSON.parse(row.input_json) as RentalIntakeCreate).data, steps: JSON.parse(row.steps_json) as RentalIntakeStep[] };
  }
  private async enqueue(id: string): Promise<void> {
    if (this.stopped) throw new Error('应用正在退出');
    const row = await this.raw(id);
    try {
      const [entry] = await this.options.tasks.enqueueBatch([{ name: RENTAL_INTAKE_MATTERS.find(m=>m.id===row.matter_id)!.name,
        metadata: { type: 'rental-intake', systemId: RENTAL_INTAKE_SYSTEM_ID, matterId: row.matter_id, details: { rentalIntakeJobId: id } },
        executor: context => this.options.businessOperation(() => this.execute(id, context)) }]);
      await this.options.database.run('UPDATE rental_intake_jobs SET task_id=? WHERE id=?', [entry.task.id, id]);
      const completion = entry.completion.then(async result => {
        const latest = await this.raw(id);
        if (result.status === 'cancelled' && active.includes(latest.phase)) await this.phase(id, latest.intent_at ? 'unknown' : 'cancelled', latest.intent_at ? '提交状态需核对' : null);
        if (result.status === 'failed' && active.includes(latest.phase)) await this.phase(id, latest.intent_at ? 'unknown' : 'failed', '任务中断，请查看原系统后继续');
        return result;
      });
      this.completions.set(id, completion); void completion.finally(() => this.completions.delete(id)).catch(() => undefined);
    } catch { await this.phase(id, 'failed', '任务未能加入队列，请继续处理'); throw new Error('任务未能加入队列'); }
  }
  private async execute(id: string, context: TaskContext): Promise<void> {
    await this.perform(id, context);
    context.signal.throwIfAborted();
    const latest = await this.raw(id);
    if (latest.phase !== 'accepted') throw new TaskPausedError(latest.error ?? '等待核对原系统后继续处理');
  }
  private async perform(id: string, context: TaskContext): Promise<void> {
    const row = await this.raw(id), input = JSON.parse(row.input_json) as RentalIntakeCreate;
    const check = async () => { context.signal.throwIfAborted(); await this.options.authorize(row.matter_id); };
    try {
      await check();
      if ((await this.options.session()).status !== 'authenticated') { await this.phase(id, 'waiting-login', '请重新登录后继续处理'); return; }
      if (row.intent_at) { await this.phase(id, 'unknown', '已有提交记录，请先核对受理结果'); return; }
      await this.phase(id, 'running'); context.report({ current: 0, total: 5, message: '核对受理事项' });
      await this.step(id, 'source', 'running');
      const source = await this.options.source.inspect(input, { expectedFingerprint: row.fingerprint ?? undefined, signal: context.signal });
      const duplicate = await this.options.database.get<{id:string}>('SELECT id FROM rental_intake_jobs WHERE fingerprint=? AND id!=? AND phase!=\'cancelled\'', [source.fingerprint, id]);
      if (duplicate) { await this.phase(id, 'needs-review', '当前原系统草稿已关联其他任务，请打开本任务对应的新受理表单'); return; }
      await this.options.database.run('UPDATE rental_intake_jobs SET fingerprint=? WHERE id=?', [source.fingerprint, id]);
      await this.step(id, 'source', 'done'); await check();
      await this.step(id, 'fill', 'running'); context.report({current:1,total:5,message:'填写受理表单'});
      const filled = await this.options.source.fill(input, { expectedFingerprint: source.fingerprint, signal: context.signal });
      await this.step(id, 'fill', 'done'); await this.step(id, 'validate', 'running');
      if (!await this.ready(id, filled)) return;
      await check(); await this.step(id, 'validate', 'done');
      context.report({current:3,total:5,message:'提交受理'}); await this.step(id, 'submit', 'running');
      // Commit the write intent before invoking the source page. A crash here can only be reconciled.
      await this.options.database.run("UPDATE rental_intake_jobs SET intent_at=?,phase='running',error='正在确认受理结果' WHERE id=?", [Date.now(),id]);
      await check();
      let result = await this.options.source.submit(input, { expectedFingerprint: source.fingerprint, signal: context.signal });
      // These checks only read the captured page receipt; they never repeat the acceptance request.
      for (let attempt = 0; result.state === 'unknown' && attempt < 20; attempt++) {
        await new Promise<void>((resolve, reject) => {
          const aborted = () => { clearTimeout(timer); reject(new Error('任务已取消')); };
          const timer = setTimeout(() => { context.signal.removeEventListener('abort', aborted); resolve(); }, 500);
          if (context.signal.aborted) aborted(); else context.signal.addEventListener('abort', aborted, {once:true});
        });
        await check();
        try { result = await this.options.source.reconcile(input, {expectedFingerprint:source.fingerprint,signal:context.signal}); }
        catch { break; }
      }
      if (result.state === 'needs-materials') {
        await this.options.database.run('UPDATE rental_intake_jobs SET intent_at=NULL WHERE id=?', [id]);
        await this.phase(id, 'needs-materials', result.message); await this.step(id, 'submit', 'failed', result.message); return;
      }
      if (result.state === 'accepted' && result.receiveNumber) {
        await this.options.database.run('UPDATE rental_intake_jobs SET receive_number=? WHERE id=?', [result.receiveNumber,id]);
        await this.phase(id, 'accepted'); await this.step(id, 'submit', 'done'); await this.step(id, 'result', 'done', '已确认原系统受理编号');
        context.report({current:5,total:5,message:'受理成功'});
      } else { await this.phase(id, 'unknown', result.message); await this.step(id, 'result', 'failed', '请核对原系统结果'); }
    } catch (error) {
      const latest = await this.raw(id);
      if (latest.intent_at) await this.phase(id, 'unknown', '提交结果未确认，请先核对原系统，勿重复提交');
      else if (context.signal.aborted) await this.phase(id, 'cancelled');
      else {
        const loggedIn = await this.options.session().catch(() => ({status:'unverified'}));
        const explanation = error instanceof Error && /^(?:原系统|当前原系统|请先|请在|一窗|申请|受理任务|所选|无法)/.test(error.message)
          ? error.message.slice(0, 200) : '请确认已打开对应受理表单，核对账号、草稿及字段后继续';
        await this.phase(id, loggedIn.status === 'authenticated' ? 'needs-review' : 'waiting-login',
          loggedIn.status === 'authenticated' ? explanation : '请重新登录一窗系统后继续处理');
        const steps = JSON.parse(latest.steps_json) as RentalIntakeStep[];
        const pending = steps.find(step => step.state === 'running');
        if (pending) await this.step(id, pending.key, 'failed', explanation);
      }
    }
  }
  private async ready(id: string, source: RentalIntakeSourceState): Promise<boolean> {
    if (source.missingFields.length) { await this.phase(id, 'needs-review', `原系统仍需补充：${source.missingFields.slice(0,6).join('、')}`); return false; }
    if (source.missingMaterials.length || !source.canSubmit) {
      await this.phase(id, 'needs-materials', `请在原系统核对所需材料：${source.missingMaterials.slice(0,6).join('、') || '材料或校验尚未完成'}`); return false;
    }
    return true;
  }
  continue(id: string): Promise<RentalIntakeJob> {
    return this.serial(async () => {
      const row = await this.raw(id); await this.options.authorize(row.matter_id);
      if (row.intent_at || ['unknown','accepted'].includes(row.phase)) throw new Error('该任务已有提交记录，请先核对受理结果');
      if (['queued','running'].includes(row.phase)) throw new Error('任务正在处理，请勿重复操作');
      if (row.phase === 'cancelled') throw new Error('任务已取消，请重新导入申请表创建任务');
      if ((await this.options.session()).status !== 'authenticated') throw new Error('请先重新登录一窗综合');
      await this.phase(id, 'queued'); await this.enqueue(id); return dto(await this.raw(id));
    });
  }
  reconcile(id: string): Promise<RentalIntakeJob> {
    return this.serial(async () => {
      const row = await this.raw(id); await this.options.authorize(row.matter_id);
      if (row.phase === 'accepted') return dto(row);
      if (!row.intent_at || !row.fingerprint) throw new Error('该任务尚未提交受理');
      const result = await this.options.source.reconcile(JSON.parse(row.input_json), { expectedFingerprint: row.fingerprint });
      if (result.state === 'accepted' && result.receiveNumber) {
        await this.options.database.run('UPDATE rental_intake_jobs SET receive_number=? WHERE id=?', [result.receiveNumber,id]);
        await this.phase(id, 'accepted'); await this.step(id, 'submit', 'done'); await this.step(id, 'result', 'done', '已核对原系统受理结果');
      } else await this.phase(id, 'unknown', '尚未确认受理编号，请在原系统核对后再处理');
      return dto(await this.raw(id));
    });
  }
  cancel(id: string): Promise<RentalIntakeJob> {
    return this.serial(async () => {
      const row = await this.raw(id); await this.options.authorize(row.matter_id);
      if (row.intent_at || row.phase === 'accepted') throw new Error('任务已提交，请先核对原系统结果');
      if (row.task_id) this.options.tasks.cancel(row.task_id);
      await this.completions.get(id)?.catch(() => undefined);
      const latest = await this.raw(id);
      if (!latest.intent_at && latest.phase !== 'accepted') await this.phase(id, 'cancelled', '已停止后续处理，原系统草稿保留');
      return dto(await this.raw(id));
    });
  }
  async stop(): Promise<void> {
    this.stopped = true; this.imports.clear(); await this.tail;
    for (const id of this.completions.keys()) { const row = await this.raw(id); if (row.task_id) this.options.tasks.cancel(row.task_id); }
    await Promise.allSettled([...this.completions.values()]);
  }
}
