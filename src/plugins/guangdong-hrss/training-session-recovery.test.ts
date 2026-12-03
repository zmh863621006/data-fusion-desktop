import { afterEach, expect, it, vi } from 'vitest';
vi.mock('electron',()=>({session:{}}));
import { HrssClient } from './client';
import { HRSS_MATTER_BY_ID } from './catalog';
const html='<form name="editform"><input name="BAE001" value="163374"></form><script>WHEREKEY="fixture";headtoken="hz_zxzj";</script>';
const prepared={organizationId:'163374',whereKey:'fixture',csrfToken:'fresh'};
const portal=()=>new Response(JSON.stringify({serviceSuccess:true,data:{curUserAccount:{loginId:'fixture-login',userId:'fixture-user'}}}));
afterEach(()=>{vi.useRealTimers();vi.restoreAllMocks()});

it('recovers a missing independent session once and uses only metadata verified by the native query page',async()=>{
 const fetcher=vi.fn();const client=new HrssClient({fetcher,minimumIntervalMs:0});client.acceptBrowserAccessToken('fixture-access');
 const recover=vi.fn(async()=>client.acceptValidatedTrainingSession('hz_zxzj=fresh',prepared));client.setTrainingSessionRecovery(recover);
 expect(await client.prepareTrainingSession()).toEqual(prepared);expect(recover).toHaveBeenCalledOnce();expect(fetcher).not.toHaveBeenCalled();
 expect(client.hasValidatedTrainingSession()).toBe(true);expect(client.hasAccessToken()).toBe(true);
});

it('renews a stale cookie through bounded SSO on a manual redirect without following it in the API client',async()=>{
 const fetcher=vi.fn(async(_url:string,_init:RequestInit)=>new Response(null,{status:302,headers:{location:'/sso/login.html'}}));
 const client=new HrssClient({fetcher,minimumIntervalMs:0});client.restoreSession({accessToken:'fixture-access',trainingCookie:'hz_zxzj=stale'});
 const recover=vi.fn(async()=>client.acceptValidatedTrainingSession('hz_zxzj=fresh',prepared));client.setTrainingSessionRecovery(recover);
 expect(await client.prepareTrainingSession(undefined,true)).toEqual(prepared);
 expect(fetcher).toHaveBeenCalledOnce();expect(fetcher.mock.calls[0][1]).toMatchObject({redirect:'manual'});expect(recover).toHaveBeenCalledOnce();
 expect(client.hasAccessToken()).toBe(true);
});

it('does not loop recovery or erase the portal login when SSO is unavailable',async()=>{
 const client=new HrssClient({fetcher:vi.fn(),minimumIntervalMs:0});client.acceptBrowserAccessToken('fixture-access');
 const recover=vi.fn(async()=>false);client.setTrainingSessionRecovery(recover);
 await expect(client.prepareTrainingSession()).rejects.toMatchObject({details:{reason:'HRSS_TRAINING_SSO_REQUIRED'}});
 expect(recover).toHaveBeenCalledOnce();expect(client.hasAccessToken()).toBe(true);
});

it('rejects fabricated or inconsistent native metadata instead of treating a cookie alone as verified',()=>{
 const client=new HrssClient({fetcher:vi.fn(),minimumIntervalMs:0});
 expect(client.acceptValidatedTrainingSession('hz_zxzj=stale',prepared)).toBe(false);
 expect(client.acceptValidatedTrainingSession('hz_zxzj=fresh',{...prepared,organizationId:'../bad'})).toBe(false);
 expect(client.hasValidatedTrainingSession()).toBe(false);
 client.acceptTrainingCookie('hz_zxzj=fresh');expect(client.hasValidatedTrainingSession()).toBe(false);
});

it('verifies a cached training session again before a task and accepts browser cookie rotation from that successful read',async()=>{
 let browserCookie='hz_zxzj=old';
 const fetcher=vi.fn(async()=>{browserCookie='hz_zxzj=fresh';return new Response(html)});
 const client=new HrssClient({fetcher,readTrainingCookie:async()=>browserCookie,minimumIntervalMs:0});
 client.acceptValidatedTrainingSession(browserCookie,{...prepared,csrfToken:'old'});
 expect((await client.prepareTrainingSession()).csrfToken).toBe('old');expect(fetcher).not.toHaveBeenCalled();
 expect((await client.prepareTrainingSession(undefined,true)).csrfToken).toBe('fresh');expect(fetcher).toHaveBeenCalledOnce();
});

it('does not accept recovery completion from a signed-out account',async()=>{
 let finish!:(value:boolean)=>void;
 const client=new HrssClient({fetcher:vi.fn(),minimumIntervalMs:0});
 const recover=vi.fn(()=>new Promise<boolean>(resolve=>{finish=resolve}));client.setTrainingSessionRecovery(recover);
 const result=client.prepareTrainingSession().catch(error=>error);await vi.waitFor(()=>expect(recover).toHaveBeenCalledOnce());
 client.setLoginVisible(true);finish(true);
 expect(await result).toMatchObject({details:{reason:'HRSS_SESSION_CHANGED'}});expect(client.hasValidatedTrainingSession()).toBe(false);
});

it('starts the portal timeout only after a long business request releases the same serial queue',async()=>{
 vi.useFakeTimers();let finish!:()=>void,active=0,maxActive=0;
 const fetcher=vi.fn(async(url:string)=>{maxActive=Math.max(maxActive,++active);if(url.includes('/portal/')){active--;return portal()}
   await new Promise<void>(resolve=>{finish=resolve});active--;return new Response(JSON.stringify({data:{total:0,records:[]}}));});
 const client=new HrssClient({fetcher,minimumIntervalMs:0});client.acceptBrowserAccessToken('fixture-access');
 const list=client.request(HRSS_MATTER_BY_ID.get('unemployment')!.sources[0],{});
 await vi.advanceTimersByTimeAsync(0);
 const deadline=new AbortController(),checking=client.validateSession(deadline.signal);
 await vi.advanceTimersByTimeAsync(10_000);deadline.abort(new DOMException('Automatic verification timeout','TimeoutError'));
 await vi.advanceTimersByTimeAsync(15_000);expect(fetcher).toHaveBeenCalledOnce();finish();await list;
 await expect(checking).resolves.toEqual({displayName:'广东人社门户会话'});expect(maxActive).toBe(1);expect(vi.getTimerCount()).toBe(0);
});

it('still respects an explicit cancellation while portal verification is queued',async()=>{
 vi.useFakeTimers();let finish!:()=>void;
 const fetcher=vi.fn(async()=>{await new Promise<void>(resolve=>{finish=resolve});return new Response(JSON.stringify({data:{total:0,records:[]}}))});
 const client=new HrssClient({fetcher,minimumIntervalMs:0});client.acceptBrowserAccessToken('fixture-access');
 const list=client.request(HRSS_MATTER_BY_ID.get('unemployment')!.sources[0],{});await vi.advanceTimersByTimeAsync(0);
 const cancel=new AbortController(),checking=client.validateSession(cancel.signal).catch(error=>error);cancel.abort();
 expect(await checking).toMatchObject({code:'TASK_CANCELLED'});finish();await list;await vi.advanceTimersByTimeAsync(0);expect(fetcher).toHaveBeenCalledOnce();
});

it('ends an active unresponsive portal check after ten seconds without clearing existing credentials or accepting a late 401',async()=>{
 vi.useFakeTimers();let finish!:(response:Response)=>void;
 const fetcher=vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve}));
 const client=new HrssClient({fetcher,minimumIntervalMs:0});client.acceptBrowserAccessToken('fixture-access');
 const checking=client.validateSession(new AbortController().signal).catch(error=>error);
 await vi.advanceTimersByTimeAsync(10_000);
 expect(await checking).toMatchObject({details:{reason:'HRSS_PORTAL_SESSION_UNVERIFIED'}});expect(client.hasAccessToken()).toBe(true);
 finish(new Response(null,{status:401}));await vi.advanceTimersByTimeAsync(0);expect(client.hasAccessToken()).toBe(true);expect(vi.getTimerCount()).toBe(0);
});

it('keeps native-session queue ownership until cancellation cleanup is complete',async()=>{
 vi.useFakeTimers();const controller=new AbortController();let cleanup!:()=>void;const order:string[]=[];
 const client=new HrssClient({fetcher:vi.fn(),minimumIntervalMs:0});
 const first=client.scheduleSessionWork(async signal=>{order.push('native');await new Promise<void>(resolve=>signal.addEventListener('abort',()=>{order.push('cleanup');cleanup=resolve},{once:true}));order.push('released');},controller.signal);
 await vi.advanceTimersByTimeAsync(0);const second=client.scheduleSessionWork(async()=>{order.push('second')});controller.abort();
 await vi.advanceTimersByTimeAsync(0);expect(order).toEqual(['native','cleanup']);cleanup();await first;await second;expect(order).toEqual(['native','cleanup','released','second']);
});
