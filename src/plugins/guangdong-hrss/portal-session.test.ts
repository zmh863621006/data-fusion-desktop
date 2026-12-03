import {expect,it,vi} from 'vitest';
vi.mock('electron',()=>({session:{}}));
import {HrssClient,HRSS_PORTAL_SESSION_PATH} from './client';
import {HRSS_MATTER_BY_ID} from './catalog';
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status});
const authenticated={serviceSuccess:true,data:{curUserAccount:{loginId:'fixture-login',userId:'fixture-user',userName:'合成用户'}}};
it('binds reusable history to verified user identities rather than tokens, browser partitions or display names',async()=>{
 let body=authenticated;
 const client=new HrssClient({fetcher:async()=>reply(body),minimumIntervalMs:0});
 client.acceptBrowserAccessToken('token-first');expect(client.handlingCacheScope()).toBeNull();
 await client.validateSession(new AbortController().signal);const first=client.handlingCacheScope();expect(first).toMatch(/^[a-f0-9]{64}$/);
 expect(JSON.stringify(client.exportSession())).not.toContain(first!);
 client.clearSession();client.acceptBrowserAccessToken('new-token-same-account');expect(client.handlingCacheScope()).toBeNull();
 await client.validateSession(new AbortController().signal);expect(client.handlingCacheScope()).toBe(first);
 client.acceptBrowserAccessToken('another-token');expect(client.handlingCacheScope()).toBeNull();
 body={serviceSuccess:true,data:{curUserAccount:{loginId:'another-login',userId:'another-user',userName:'合成用户'}}};
 await client.validateSession(new AbortController().signal);expect(client.handlingCacheScope()).not.toBe(first);
 client.restoreSession({accessToken:'persisted-token',handlingCacheScope:first});expect(client.handlingCacheScope()).toBeNull();
});

it('verifies the portal without a business token and keeps independent business requests guarded',async()=>{
 const fetcher=vi.fn(async()=>reply(authenticated));const client=new HrssClient({fetcher,minimumIntervalMs:0});
 expect(client.hasSession()).toBe(false);
 await expect(client.validateSession(new AbortController().signal)).resolves.toEqual({displayName:'广东人社门户会话'});
 expect(client.hasSession()).toBe(true);expect(client.hasAccessToken()).toBe(false);expect(client.exportSession()).toBeNull();
 expect(fetcher.mock.calls[0]).toMatchObject(['https://hrss.gdgov.cn'+HRSS_PORTAL_SESSION_PATH,{method:'POST',body:'',redirect:'error'}]);
 const source=HRSS_MATTER_BY_ID.get('unemployment')!.sources[0];
 await expect(client.request(source,{})).rejects.toMatchObject({code:'SYSTEM_LOGIN_REQUIRED'});
 expect(fetcher).toHaveBeenCalledOnce();
});

it.each([{}, {serviceSuccess:true}, {serviceSuccess:false,data:authenticated.data},
 {serviceSuccess:true,data:{curUserAccount:{loginId:'fixture-login'}}},
 {serviceSuccess:true,data:{curUserAccount:{...authenticated.data.curUserAccount,userName:'未登录'}}},
])('does not authenticate an incomplete or denied identity envelope %j',async body=>{
 const client=new HrssClient({fetcher:async()=>reply(body),minimumIntervalMs:0});
 await expect(client.validateSession(new AbortController().signal)).rejects.toMatchObject({code:'REMOTE_REQUEST_FAILED',details:{reason:'HRSS_PORTAL_SESSION_UNVERIFIED'}});
 expect(client.hasSession()).toBe(false);
});

it.each([401,403])('expires the full portal login for confirmed HTTP %s',async status=>{
 const client=new HrssClient({fetcher:async()=>reply({},status),minimumIntervalMs:0});
 client.restoreSession({accessToken:'fixture-access',rawCookie:'WGBT_SESSION=fixture',trainingCookie:'hz_zxzj=fixture'});
 await expect(client.validateSession(new AbortController().signal)).rejects.toMatchObject({code:'SESSION_EXPIRED',details:{httpStatus:status}});
 expect(client.hasSession()).toBe(false);expect(client.exportSession()).toBeNull();
});

it.each(['success','expired'])('ignores a late portal %s after sign-out and a new login',async mode=>{
 let finish!:(response:Response)=>void;
 const fetcher=vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve}));
 const client=new HrssClient({fetcher,minimumIntervalMs:0});client.restoreSession({accessToken:'fixture-old'});
 const checking=client.validateSession(new AbortController().signal).catch(error=>error);
 await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledOnce());
 client.setLoginVisible(true);client.setLoginVisible(false);client.acceptBrowserAccessToken('fixture-new');
 finish(mode==='success'?reply(authenticated):reply({},401));
 expect(await checking).toMatchObject({details:{reason:'HRSS_SESSION_CHANGED'}});
 expect(client.exportSession()).toMatchObject({accessToken:'fixture-new'});
});

it.each(['access','wgbt','training'])('preserves a fresh %s credential when an older portal probe returns 401',async kind=>{
 let finish!:(response:Response)=>void;
 const fetcher=vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve}));
 const client=new HrssClient({fetcher,minimumIntervalMs:0});
 const checking=client.validateSession(new AbortController().signal).catch(error=>error);
 await vi.waitFor(()=>expect(fetcher).toHaveBeenCalledOnce());
 if(kind==='access')client.acceptBrowserAccessToken('fixture-fresh');
 else if(kind==='wgbt')client.acceptBrowserCookie('WGBT_SESSION=fixture-fresh');
 else client.acceptTrainingCookie('hz_zxzj=fixture-fresh');
 const saved=client.exportSession();finish(reply({},401));
 expect(await checking).toMatchObject({details:{reason:'HRSS_SESSION_CHANGED'}});
 expect(client.exportSession()).toEqual(saved);
});
