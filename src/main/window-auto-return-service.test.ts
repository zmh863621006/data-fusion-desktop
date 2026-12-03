import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeSqliteDriver } from '../core/storage/database';
import { WindowAutoReturnService } from './window-auto-return-service';
import { windowAutoReturnDates } from '../core/hrss/auto-return';
import { assertSystemLicensed } from '../core/license/gate';
import type { LicenseGrant } from '../core/license/types';
import type { RuntimeTask } from '../core/tasks/engine';

describe('login-edge annual window collection', () => {
  let db: NodeSqliteDriver, service: WindowAutoReturnService, grant: LicenseGrant, loggedIn: boolean;
  let active: RuntimeTask[], stored: RuntimeTask[];
  const submit = vi.fn(), cancel = vi.fn(), sessionProbe = vi.fn();
  const matters = [
    { id: 'street-startup-rent-subsidy', name: '街道业务', executionMode: 'one-click-return' },
    { id: 'street-one-time-job-expansion-subsidy', name: '原站无权限', executionMode: 'one-click-return', queryAvailable: false },
    { id: 'unemployment', name: '人资列表', executionMode: 'one-click-return' },
  ];
  beforeEach(async () => {
    vi.clearAllMocks(); db = new NodeSqliteDriver(':memory:'); active = []; stored = []; loggedIn = true;
    grant = { licenseId: 'fixture', expiresAt: Date.now() + 60_000, allowedSystems: ['guangdong-hrss', 'shenzhen-integrated-services'], allowAutoSync: true };
    submit.mockResolvedValue({ batchId: 'batch', taskIds: ['auto-1', 'auto-2'], count: 2 });
    sessionProbe.mockImplementation(async () => ({ systemId:'guangdong-hrss',status:loggedIn?'authenticated':'logged-out' }));
    service = new WindowAutoReturnService({ database: db, plugin: id => ({ matters: id === 'guangdong-hrss' ? matters : matters.slice(0, 1), getSessionState: sessionProbe }) as any,
      authorize: async id => { assertSystemLicensed(grant, id); return grant; }, tasks: () => ({ list: () => active, get: (id: string) => active.find(task => task.id === id), cancel }) as any,
      batches: () => ({ submit }) as any, storedTasks: async () => stored, operation: work => work(), now: () => Date.parse('2026-12-31T16:01:00Z') });
    await service.initialize();
  });
  afterEach(async () => { await service.stop(); await db.close(); });
  it('defaults off, scopes to window matters, and uses Shanghai calendar years', async () => {
    service.onSessionState('guangdong-hrss', 'authenticated'); await service.tick(); expect(submit).not.toHaveBeenCalled();
    expect(await service.state('guangdong-hrss')).toMatchObject({ enabled: false, eligibleMatterCount: 1, unavailableMatterCount: 1 });
    expect(windowAutoReturnDates(Date.parse('2026-12-31T16:01:00Z'))).toEqual({ startDate: '2027-01-01', endDate: '2027-01-01' });
  });
  it('starts once when enabled while logged in and does not replay polling/unverified transitions', async () => {
    await service.save('guangdong-hrss', true); await service.tick();
    expect(submit).toHaveBeenCalledWith('guangdong-hrss', { matterIds: ['street-startup-rent-subsidy'], startDate: '2027-01-01', endDate: '2027-01-01' }, undefined, true, expect.any(Function));
    for (const status of ['authenticated', 'unverified', 'authenticated', 'authenticated']) service.onSessionState('guangdong-hrss', status);
    await service.tick(); expect(submit).toHaveBeenCalledTimes(1);
    service.onSessionState('guangdong-hrss', 'logged-out'); service.onSessionState('guangdong-hrss', 'authenticated'); await service.tick(); expect(submit).toHaveBeenCalledTimes(2);
  });
  it('honors a persisted enabled plan on the next application start without a fresh save click', async () => {
    await db.run("INSERT INTO window_auto_return_plans(system_id,enabled) VALUES('guangdong-hrss',1)");
    service.onSessionState('guangdong-hrss', 'authenticated'); await service.tick();
    expect(submit).toHaveBeenCalledTimes(1); expect((await service.state('guangdong-hrss')).lastBatchId).toBe('batch');
  });
  it('cancels the pending children of a submission disabled while it was registering', async () => {
    let complete!: (value: unknown) => void;
    submit.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
    await service.save('guangdong-hrss', true);
    for (let i=0;i<20&&!complete;i++) await new Promise(resolve=>setImmediate(resolve));
    expect(complete).toBeTypeOf('function'); await service.save('guangdong-hrss', false);
    active=[{id:'auto-1',status:'queued'},{id:'auto-2',status:'queued'}] as RuntimeTask[];
    complete({batchId:'batch',taskIds:['auto-1','auto-2'],count:2}); await service.tick();
    expect(cancel.mock.calls).toEqual([['auto-1'],['auto-2']]); expect((await service.state('guangdong-hrss')).enabled).toBe(false);
  });
  it('ignores a stale successful login probe after the user has disabled the switch', async () => {
    let finish!: (value: unknown) => void;
    sessionProbe.mockImplementationOnce(() => new Promise(resolve => { finish=resolve; }));
    const enabling=service.save('guangdong-hrss',true);
    for(let i=0;i<20&&!finish;i++)await new Promise(resolve=>setImmediate(resolve));
    await service.save('guangdong-hrss',false);finish({systemId:'guangdong-hrss',status:'authenticated'});await enabling;await service.tick();
    expect(submit).not.toHaveBeenCalled();expect((await service.state('guangdong-hrss')).enabled).toBe(false);
  });
  it('guards a queued automatic child against a switch or login change after registration', async () => {
    await service.save('guangdong-hrss',true);await service.tick();const guard=submit.mock.calls[0][4];
    await expect(guard()).resolves.toBeUndefined();service.onSessionState('guangdong-hrss','expired');await expect(guard()).rejects.toThrow('登录状态');
  });
  it('waits for login, keeps the two switches independent, and never includes unlicensed matters', async () => {
    loggedIn = false; await service.save('guangdong-hrss', true); await service.tick(); expect(submit).not.toHaveBeenCalled();
    expect((await service.state('guangdong-hrss')).status).toBe('waiting-login');
    grant.allowedMatters = { 'guangdong-hrss': [] }; service.onSessionState('guangdong-hrss', 'authenticated'); await service.tick(); expect(submit).not.toHaveBeenCalled();
    await service.save('shenzhen-integrated-services', true); loggedIn = true; service.onSessionState('shenzhen-integrated-services', 'authenticated'); await service.tick();
    expect(submit).toHaveBeenCalledTimes(1); expect(submit.mock.calls[0][0]).toBe('shenzhen-integrated-services');
    expect((await service.state('guangdong-hrss')).enabled).toBe(true);
  });
  it('queues behind existing tasks, and disabling cancels only pending automatic tasks', async () => {
    active = [{ id: 'manual', systemId: 'guangdong-hrss', status: 'running' } as RuntimeTask];
    await service.save('guangdong-hrss', true); await service.tick(); expect(submit).not.toHaveBeenCalled();
    active = []; await service.tick(); expect(submit).toHaveBeenCalledTimes(1);
    stored = [{ id: 'auto-1', status: 'queued' }, { id: 'auto-2', status: 'running' }] as RuntimeTask[]; active = stored;
    await service.save('guangdong-hrss', false); expect(cancel.mock.calls).toEqual([['auto-1']]);
    service.onSessionState('guangdong-hrss', 'authenticated'); await service.tick(); expect(submit).toHaveBeenCalledTimes(1);
  });
  it('reauthenticates and continues an active automatic batch without scheduling the whole year again', async () => {
    await service.save('guangdong-hrss', true); await service.tick();
    active=[{id:'auto-1',type:'data-return',name:'自动任务',progress:{current:0},createdAt:0,systemId:'guangdong-hrss',status:'queued',details:{returnBatchId:'batch'}}];
    stored=active;service.onSessionState('guangdong-hrss','expired');expect((await service.state('guangdong-hrss')).status).toBe('waiting-login');
    service.onSessionState('guangdong-hrss','authenticated');await service.tick();
    active=[];await service.tick();expect(submit).toHaveBeenCalledTimes(1);
  });
  it('checks automatic permission before enabling and each launch, and state reads issue no source calls', async () => {
    grant.allowAutoSync = false; await expect(service.save('guangdong-hrss', true)).rejects.toThrow('自动同步');
    expect((await service.state('guangdong-hrss')).canEnable).toBe(false); expect(submit).not.toHaveBeenCalled();
    await expect(service.save('another-system', true)).rejects.toThrow('窗口业务系统无效');
    await expect(service.save('guangdong-hrss', 'true')).rejects.toThrow('布尔值');
  });
  it('reports committed records rather than four-step progress and preserves partial outcomes', async () => {
    await service.save('shenzhen-integrated-services', true); await service.tick();
    stored = [{ id: 'one', matterId: 'street-startup-rent-subsidy', status: 'completed', progress: { current: 4, total: 4, recordCount: 120, partial: true } }] as RuntimeTask[];
    expect(await service.state('shenzhen-integrated-services')).toMatchObject({ processedRecords: 120, status: 'attention', taskCounts: { completed: 1, total: 1 } });
  });
});
