import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeSqliteDriver } from '../core/storage/database';
import { SqliteLocalRepository } from '../core/storage/sqlite-repository';
import { SqlitePlatformStore } from '../core/storage/platform-store';
import { TaskEngine } from '../core/tasks/engine';
import { AppError } from '../core/errors/app-error';
import { assertSystemLicensed } from '../core/license/gate';
import type { BusinessSystemPlugin } from '../core/plugins/types';
import type { LicenseGrant } from '../core/license/types';
import { WindowAutoReturnService } from './window-auto-return-service';
import { ReturnBatchService } from './return-batch-service';

const systemId='guangdong-hrss', ids=['street-startup-rent-subsidy','street-one-time-startup-subsidy'];
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
async function until(check:()=>boolean){for(let i=0;i<300;i++){if(check())return;await turn();}throw Error('Integration fixture did not settle');}
describe('annual login collection with real serialized child tasks',()=>{
  let db:NodeSqliteDriver,store:SqlitePlatformStore,tasks:TaskEngine,auto:WindowAutoReturnService,release:()=>void,loggedIn:boolean,scope:string|null;
  let batches:ReturnBatchService;
  const execute=vi.fn();
  beforeEach(async()=>{
    vi.clearAllMocks();loggedIn=true;scope='a'.repeat(64);
    db=new NodeSqliteDriver(':memory:');await new SqliteLocalRepository(db).initialize();store=new SqlitePlatformStore(db);await store.initialize();tasks=new TaskEngine(store,2);
    const grant:LicenseGrant={licenseId:'integration',expiresAt:Date.now()+60000,allowedSystems:[systemId],allowedMatters:{[systemId]:ids},allowAutoSync:true};
    const getState=async()=>({systemId,status:loggedIn?'authenticated' as const:'expired' as const});
    const plugin:BusinessSystemPlugin={id:systemId,name:'合成窗口系统',version:'1',initialize:async()=>{},getSessionState:getState,
      auth:{getState,login:getState,logout:async()=>{},getSessionForRequest:async()=>({})},
      sessionRecovery:{snapshot:()=>null,restore:()=>{},validate:async()=>({}),homeUrl:()=>'',handlingCacheScope:()=>scope},
      matters:ids.map(id=>({id,name:id,executionMode:'one-click-return',uniqueKey:['recordKey'],querySchema:[{key:'startDate',label:'开始日期',type:'date',required:true},{key:'endDate',label:'截止日期',type:'date',required:true}],
        createDefaultContext:()=>({page:1,pageSize:200,filters:{startDate:'2026-12-01',endDate:'2026-12-03'}}),query:async()=>({rows:[],total:0,page:1,pageSize:200})}))};
    const authorize=async(id:string,matter?:string)=>{assertSystemLicensed(grant,id,matter);return grant;};
    batches=new ReturnBatchService({plugin:()=>plugin,requireLicense:authorize,tasks:()=>tasks,
      storedTasks:(id,batch)=>store.returnBatchTasks(id,batch),execute});
    auto=new WindowAutoReturnService({database:db,plugin:()=>plugin,authorize,tasks:()=>tasks,batches:()=>batches,
      storedTasks:(id,batch)=>store.returnBatchTasks(id,batch),operation:work=>work()});await auto.initialize();
  });
  afterEach(async()=>{release?.();await auto.stop();await tasks.stop();await db.close();});
  it('continues untouched queued matters after the same account logs in again',async()=>{
    const first=new Promise<void>(resolve=>{release=resolve;});
    execute.mockImplementation(async(_system,matter)=>{if(matter===ids[0]){await first;throw new AppError('SESSION_EXPIRED','合成登录已失效');}return{total:1};});
    await auto.save(systemId,true);await auto.tick();await until(()=>execute.mock.calls.length===1);
    loggedIn=false;scope=null;auto.onSessionState(systemId,'expired');release();
    await until(()=>tasks.list().some(task=>task.status==='failed'));expect(tasks.list().filter(task=>task.status==='queued')).toHaveLength(1);
    loggedIn=true;scope='a'.repeat(64);tasks.resumeSystem(systemId);auto.onSessionState(systemId,'authenticated');
    await until(()=>tasks.list().some(task=>task.matterId===ids[1]&&task.status==='completed'));await auto.tick();
    expect(execute.mock.calls.map(call=>call[1])).toEqual(ids);expect(tasks.list()).toHaveLength(2);
    expect(await auto.state(systemId)).toMatchObject({status:'attention',taskCounts:{failed:1,completed:1,total:2}});
  });
  it('blocks the old queued matters when reauthentication uses a different source account',async()=>{
    const first=new Promise<void>(resolve=>{release=resolve;});
    execute.mockImplementation(async()=>{await first;throw new AppError('SESSION_EXPIRED','合成登录已失效');});
    await auto.save(systemId,true);await auto.tick();await until(()=>execute.mock.calls.length===1);
    loggedIn=false;scope=null;auto.onSessionState(systemId,'expired');release();await until(()=>tasks.list().some(task=>task.status==='failed'));
    loggedIn=true;scope='b'.repeat(64);tasks.resumeSystem(systemId);auto.onSessionState(systemId,'authenticated');
    await until(()=>tasks.list().every(task=>task.status==='failed'));expect(execute).toHaveBeenCalledTimes(1);
    expect(tasks.list().find(task=>task.matterId===ids[1])?.error).toContain('账号已切换');
  });
  it('disabling cancels waiting work while allowing the current matter to finish saving',async()=>{
    const first=new Promise<void>(resolve=>{release=resolve;});execute.mockImplementation(async()=>{await first;return{total:1};});
    await auto.save(systemId,true);await auto.tick();await until(()=>execute.mock.calls.length===1);
    await auto.save(systemId,false);release();await until(()=>tasks.list().every(task=>['completed','cancelled'].includes(task.status)));
    expect(execute).toHaveBeenCalledTimes(1);expect(tasks.list().map(task=>task.status).sort()).toEqual(['cancelled','completed']);
  });
  it('records the daily reservation before source work and still permits explicit manual supplements',async()=>{
    execute.mockImplementation(async()=>{
      expect(await db.get('SELECT COUNT(*) n FROM window_auto_return_days')).toEqual({n:1});
      return{total:1};
    });
    await auto.save(systemId,true);await auto.tick();
    await until(()=>tasks.list().length===2&&tasks.list().every(task=>['completed','failed'].includes(task.status)));
    expect(tasks.list().every(task=>task.status==='completed')).toBe(true);
    auto.onSessionState(systemId,'expired');auto.onSessionState(systemId,'authenticated');await auto.tick();expect(execute).toHaveBeenCalledTimes(2);
    await batches.submit(systemId,{matterIds:[ids[0]],startDate:'2026-01-01',endDate:'2026-12-03'});
    await until(()=>execute.mock.calls.length===3);expect(tasks.list()).toHaveLength(3);
  });
});
