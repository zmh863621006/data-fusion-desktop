import type { DatabaseDriver } from '../core/storage/database';
import type { BusinessSystemPlugin } from '../core/plugins/types';
import type { LicenseGrant } from '../core/license/types';
import type { RuntimeTask, TaskEngine } from '../core/tasks/engine';
import { assertFeatureLicensed } from '../core/license/gate';
import { isHrssStreetMatter } from '../core/hrss/matter-scopes';
import { windowAutoReturnDates, windowAutoReturnSystem, type WindowAutoReturnState } from '../core/hrss/auto-return';
import { taskHasGaps } from '../core/tasks/outcome';
import type { ReturnBatchService } from './return-batch-service';

interface Plan { system_id: string; enabled: number; last_started_at: number | null; last_batch_id: string | null; last_error: string | null }
interface Dependencies {
  database: DatabaseDriver;
  plugin(id: string): BusinessSystemPlugin | undefined;
  authorize(id: string): Promise<LicenseGrant>;
  tasks(): TaskEngine;
  batches(): ReturnBatchService;
  storedTasks(systemId: string, batchId: string): Promise<RuntimeTask[]>;
  operation<T>(work: () => Promise<T>): Promise<T>;
  now?: () => number;
}
const emptyCounts = (): WindowAutoReturnState['taskCounts'] => ({ queued: 0, running: 0, paused: 0, completed: 0, failed: 0, cancelled: 0, total: 0 });

/** Login-edge collection only. Reading its state never probes or queries a source system. */
export class WindowAutoReturnService {
  private readonly authenticated = new Set<string>();
  private readonly pending = new Set<string>();
  private readonly starting = new Set<string>();
  private readonly versions = new Map<string, number>();
  private readonly switchVersions = new Map<string, number>();
  private readonly operations = new Set<Promise<unknown>>();
  private stopped = false;
  private timer?: ReturnType<typeof setInterval>;
  private tickPromise?: Promise<void>;
  private readonly now: () => number;
  constructor(private readonly deps: Dependencies) { this.now = deps.now ?? Date.now; }
  async initialize() {
    await this.deps.database.exec(`CREATE TABLE IF NOT EXISTS window_auto_return_plans(
      system_id TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 0,last_started_at INTEGER,last_batch_id TEXT,last_error TEXT);`);
  }
  start() {
    this.timer = setInterval(() => { void this.tick().catch(() => console.warn('自动回流状态暂未保存')); }, 10_000); this.timer.unref();
  }
  private plan(id: string): Promise<Plan> {
    return this.deps.database.get<Plan>('SELECT * FROM window_auto_return_plans WHERE system_id=?', [id])
      .then(row => row ?? { system_id: id, enabled: 0, last_started_at: null, last_batch_id: null, last_error: null });
  }
  private selection(id: string, grant: LicenseGrant) {
    const allowed = grant.allowedMatters?.[id];
    const all = (this.deps.plugin(id)?.matters ?? []).filter(matter => (!allowed || allowed.includes(matter.id))
      && (id !== 'guangdong-hrss' || isHrssStreetMatter(matter.id)));
    return { eligible: all.filter(matter => matter.queryAvailable !== false && matter.executionMode === 'one-click-return'),
      unavailable: all.filter(matter => matter.queryAvailable === false).length };
  }
  onSessionState(id: string, status: string) {
    if (!['guangdong-hrss', 'shenzhen-integrated-services'].includes(id) || this.stopped) return;
    if (status === 'logged-out' || status === 'expired') {
      this.authenticated.delete(id); this.pending.delete(id); this.versions.set(id, (this.versions.get(id) ?? 0) + 1);
    } else if (status === 'authenticated' && !this.authenticated.has(id)) {
      this.authenticated.add(id); this.pending.add(id); void this.tick().catch(() => console.warn('自动回流状态暂未保存'));
    }
    // A temporary verification failure neither means logout nor creates another login edge.
  }
  async state(input: unknown): Promise<WindowAutoReturnState> {
    const id = windowAutoReturnSystem(input); await this.deps.authorize(id);
    const plan = await this.plan(id), counts = emptyCounts();
    const stored = plan.last_batch_id ? await this.deps.storedTasks(id, plan.last_batch_id) : [];
    const grant = await this.deps.authorize(id), selected = this.selection(id, grant);
    const allowed = grant.allowedMatters?.[id];
    const tasks = stored.filter(task => task.matterId && (!allowed || allowed.includes(task.matterId)))
      .map(task => this.deps.tasks().get(task.id) ?? task);
    let processedRecords = 0;
    for (const task of tasks) { counts[task.status]++; counts.total++; processedRecords += task.progress.recordCount ?? 0; }
    const current = tasks.find(task => task.status === 'running'), running = this.starting.has(id) || counts.running + counts.queued + counts.paused > 0;
    const status = !plan.enabled ? 'off' : !this.authenticated.has(id) ? 'waiting-login' : this.starting.has(id) ? 'starting' : running ? 'running'
      : plan.last_error || counts.failed || counts.cancelled || tasks.some(taskHasGaps) ? 'attention'
      : this.pending.has(id) ? 'starting' : counts.total ? 'completed' : 'waiting-login';
    return { systemId: id, enabled: Boolean(plan.enabled), running, status,
      lastStartedAt: plan.last_started_at, lastBatchId: plan.last_batch_id, lastError: plan.last_error,
      eligibleMatterCount: selected.eligible.length, unavailableMatterCount: selected.unavailable,
      canEnable: Boolean(grant.allowAutoSync) && selected.eligible.length > 0, taskCounts: counts, processedRecords,
      incompleteMatterCount: tasks.filter(taskHasGaps).length,
      currentMatterName: current?.name, lastMessage: current?.progress.message
        ?? (this.pending.has(id) && !this.starting.has(id) ? '等待当前系统任务完成后自动回流' : undefined) };
  }
  async save(input: unknown, enabled: unknown): Promise<WindowAutoReturnState> {
    const id = windowAutoReturnSystem(input);
    if (typeof enabled !== 'boolean') throw new Error('自动回流开关必须为布尔值');
    const grant = await this.deps.authorize(id);
    if (enabled) {
      assertFeatureLicensed(grant, 'auto-sync');
      if (!this.selection(id, grant).eligible.length) throw new Error('当前没有可自动回流的窗口业务');
    }
    this.versions.set(id, (this.versions.get(id) ?? 0) + 1);
    this.switchVersions.set(id, (this.switchVersions.get(id) ?? 0) + 1);
    const saveVersion = this.versions.get(id);
    await this.deps.database.run(`INSERT INTO window_auto_return_plans(system_id,enabled) VALUES(?,?)
      ON CONFLICT(system_id) DO UPDATE SET enabled=excluded.enabled,last_error=NULL`, [id, enabled ? 1 : 0]);
    if (!enabled) {
      this.pending.delete(id);
      const plan = await this.plan(id);
      if (plan.last_batch_id) for (const task of await this.deps.storedTasks(id, plan.last_batch_id)) {
        if (['queued','paused'].includes(this.deps.tasks().get(task.id)?.status ?? '')) this.deps.tasks().cancel(task.id);
      }
    } else {
      // Enabling while already logged in is also an explicit request to collect.
      this.authenticated.delete(id);
      const state = await this.deps.plugin(id)?.getSessionState();
      const latest = await this.plan(id);
      if (state && latest.enabled && this.versions.get(id) === saveVersion) this.onSessionState(id, state.status);
    }
    return this.state(id);
  }
  tick(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.tickPromise) return this.tickPromise;
    const work = this.runTick().finally(() => { this.operations.delete(work); this.tickPromise = undefined; });
    this.tickPromise = work; this.operations.add(work); return work;
  }
  private async runTick() {
    for (const id of [...this.pending]) {
      if (this.stopped) return;
      const version = this.versions.get(id) ?? 0;
      const switchVersion = this.switchVersions.get(id) ?? 0;
      const plan = await this.plan(id);
      if ((this.versions.get(id) ?? 0) !== version) continue;
      if (!plan.enabled || !this.authenticated.has(id)) { this.pending.delete(id); continue; }
      // Auto collection never adds a second full-year batch behind a user's existing task.
      const active = this.deps.tasks().list().filter(task => task.systemId === id && ['running', 'queued', 'paused'].includes(task.status));
      if (active.length) {
        // Reauthentication resumes an existing automatic batch; it must not also schedule another full year.
        if (plan.last_batch_id && active.some(task => task.details?.returnBatchId === plan.last_batch_id)) this.pending.delete(id);
        continue;
      }
      this.starting.add(id);
      try {
        await this.deps.operation(async () => {
          const grant = await this.deps.authorize(id); assertFeatureLicensed(grant, 'auto-sync');
          const selected = this.selection(id, grant);
          if (!selected.eligible.length) throw new Error('当前没有可自动回流的窗口业务');
          if (this.stopped || (this.versions.get(id) ?? 0) !== version || !this.authenticated.has(id)) return;
          let accountScope = this.deps.plugin(id)?.sessionRecovery?.handlingCacheScope?.() ?? null;
          const guard = async (phase: 'enqueue' | 'execute' = 'enqueue') => {
            const latest = await this.plan(id);
            if (this.stopped || !latest.enabled || (this.switchVersions.get(id) ?? 0) !== switchVersion || !this.authenticated.has(id)
              || phase === 'enqueue' && (this.versions.get(id) ?? 0) !== version) throw new Error('自动回流已关闭或登录状态已变化');
            const plugin = this.deps.plugin(id);
            let currentScope = plugin?.sessionRecovery?.handlingCacheScope?.() ?? null;
            if (accountScope && !currentScope && phase === 'execute') {
              const state = await plugin?.getSessionState();
              if (this.stopped || (this.switchVersions.get(id) ?? 0) !== switchVersion || !this.authenticated.has(id)
                || state?.status !== 'authenticated') throw new Error('自动回流已关闭或等待重新登录');
              currentScope = plugin?.sessionRecovery?.handlingCacheScope?.() ?? null;
            }
            if (accountScope && currentScope !== accountScope) throw new Error('原系统账号已切换，请停止旧任务后重新回流');
            accountScope ??= currentScope;
          };
          await guard();
          const batch = await this.deps.batches().submit(id, { ...windowAutoReturnDates(this.now()), matterIds: selected.eligible.map(matter => matter.id) }, undefined, true, guard);
          // This batch is always registered for status/cancellation, even if disabled during submission.
          await this.deps.database.run('UPDATE window_auto_return_plans SET last_started_at=?,last_batch_id=?,last_error=NULL WHERE system_id=?', [this.now(), batch.batchId, id]);
          if (this.stopped || (this.switchVersions.get(id) ?? 0) !== switchVersion || !(await this.plan(id)).enabled) {
            for (const taskId of batch.taskIds) if (['queued','paused'].includes(this.deps.tasks().get(taskId)?.status ?? '')) this.deps.tasks().cancel(taskId);
          }
        });
      } catch (error) {
        if (!this.stopped && (this.versions.get(id) ?? 0) === version) await this.deps.database.run('UPDATE window_auto_return_plans SET last_error=? WHERE system_id=?',
          [error instanceof Error ? error.message.slice(0, 240) : '自动回流未启动，请重新开启后重试', id]);
      } finally { if ((this.versions.get(id) ?? 0) === version) this.pending.delete(id); this.starting.delete(id); }
    }
  }
  async stop() { this.stopped = true; if (this.timer) clearInterval(this.timer); this.pending.clear(); await Promise.allSettled([...this.operations]); }
}
