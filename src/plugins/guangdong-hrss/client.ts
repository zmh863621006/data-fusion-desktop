import { session } from 'electron';
import { load } from 'cheerio';
import { AppError } from '../../core/errors/app-error';
import { createHash } from 'node:crypto';
import { HrssRequestGate, isHrssRequestTimeout } from './request-gate';
import { businessRequestUserAgent } from '../../core/network/user-agent';
import { HRSS_MATTER_DEFINITIONS, HRSS_ORIGIN, HRSS_PARTITION, type HrssListSource } from './catalog';
import { HRSS_HANDLING_RECORD_PATH } from './street';
import { HRSS_EMPLOYMENT_HANDLING_PATH } from './employment-handling';

export type HrssFetch = (url: string, init: RequestInit) => Promise<Response>;
export interface HrssCredential { accessToken?: string; rawCookie?: string; trainingCookie?: string; observedAt?: number; /** Legacy snapshot metadata; never treated as a known server TTL. */ expiresAt?: number }
export interface HrssTrainingSession { organizationId: string; whereKey: string; csrfToken: string }
const TRAINING_PAGE='/ZXZJ/jycyzjgl/web/cypxbt/cxjd/cxjd.do';
/** Original portal Base.submit read-only identity check, independent of business tokens. */
export const HRSS_PORTAL_SESSION_PATH='/portal/indexRestService/getCurUserAccount';
export interface HrssClientOptions { fetcher?: HrssFetch; now?: () => number; minimumIntervalMs?: number; readTrainingCookie?:()=>Promise<string|undefined> }
export interface HrssListPage { rows: Record<string, unknown>[]; total: number }
const validCredential = (value: unknown): value is string => typeof value==='string' && value.trim().length>0 && value.length<=65_536 && !/[\r\n]/.test(value);
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value==='object' && !Array.isArray(value);
const failure = (message: string,reason?:string) => new AppError('REMOTE_REQUEST_FAILED', message, {retryable:false,...(reason?{reason}:{})});
type CredentialKind='access'|'wgbt'|'training';
interface CredentialSnapshot {kind:CredentialKind;generation:number;value:string}
const notReady=(kind:CredentialKind)=>new AppError('SYSTEM_LOGIN_REQUIRED',kind==='training'?'创业培训独立会话尚未准备好，请稍后重试':kind==='wgbt'?'请先在原站打开一次性扩岗业务，获取该业务独立会话':'请先在原站完成人社登录并打开就业业务',{
  reason:kind==='training'?'HRSS_TRAINING_NOT_READY':kind==='wgbt'?'HRSS_WGBT_NOT_READY':'HRSS_EMPLOYMENT_NOT_READY',retryable:false,
});
const changed=()=>failure('人社会话已切换，请重新检测或重试本次任务','HRSS_SESSION_CHANGED');
const checkHttpTimeout = (response: Response): void => {
  if(response.status===408 || response.status===504) throw new AppError('REMOTE_TIMEOUT','人社系统请求超时');
};

/** Only documented list envelopes are accepted. Java's outer HttpParameterEntity wrapper is optional. */
export function decodeHrssList(value: unknown, rowField: 'records'|'rows', countOnly=false,expectedTotal?:number): HrssListPage {
  let cursor=value;
  for(let depth=0;depth<4;depth++) {
    if(!object(cursor)) break;
    const code=cursor.code;
    if(code===401 || code===403 || code==='401' || code==='403') throw new AppError('SESSION_EXPIRED','人社平台会话已失效，请在原站重新登录');
    if(cursor.success===false || cursor.error || (code!==undefined && !/^(?:0+|200|SUCCESS)$/i.test(String(code)))) throw failure('人社平台未返回成功的列表结果');
    const rawTotal=cursor.total;
    let total=typeof rawTotal==='number'?rawTotal:(typeof rawTotal==='string' && /^\d+$/.test(rawTotal)?Number(rawTotal):rawTotal===undefined&&Array.isArray(cursor[rowField])&&expectedTotal!==undefined?expectedTotal:NaN);
    // The unemployment page omits counting (total=0); its separate count endpoint is authoritative.
    // Keep a nonzero page/count disagreement visible so real concurrent changes still fail completeness checks.
    if(!countOnly && total===0 && expectedTotal!==undefined) total=expectedTotal;
    if(Number.isSafeInteger(total) && total>=0 && (countOnly || Array.isArray(cursor[rowField]))) {
      const rows=countOnly?[]:cursor[rowField] as unknown[];
      if(rows.some(row=>!object(row))) throw failure('人社平台列表包含无法识别的记录');
      return {rows:rows as Record<string,unknown>[],total};
    }
    cursor=cursor.data;
  }
  throw failure('人社平台列表结构不完整，未保存本次结果');
}

/** Credentials remain in the main-process instance; snapshots are consumed only by encrypted session recovery. */
export class HrssClient {
  private credential: HrssCredential = {};
  private trainingSession?: HrssTrainingSession;
  private trainingSessionGeneration?:number;
  private loginVisible=false;
  private portalVerified=false;
  private verifiedAccountScope: string | null = null;
  handlingCacheScope(): string | null { return !this.loginVisible ? this.verifiedAccountScope : null; }
  private sessionGeneration=0;
  private readonly generations:Record<CredentialKind,number>={access:0,wgbt:0,training:0};
  private readonly now: () => number;
  private readonly fetcher: HrssFetch;
  private readonly gate: HrssRequestGate;
  private readonly readTrainingCookie?:()=>Promise<string|undefined>;
  private recoverTrainingSession?: (signal?: AbortSignal) => Promise<boolean>;
  private readonly allowed = new Map([...HRSS_MATTER_DEFINITIONS.flatMap(m=>m.sources.flatMap(s=>[[s.path,s.method],...(s.countPath?[[s.countPath,'GET']]:[])] as [string,string][])),[HRSS_HANDLING_RECORD_PATH,'POST'] as [string,string],[HRSS_EMPLOYMENT_HANDLING_PATH,'POST'] as [string,string]]);
  constructor(options: HrssClientOptions={}) {
    this.now=options.now??Date.now;
    this.readTrainingCookie=options.readTrainingCookie??(options.fetcher?undefined:async()=>{
      const cookies=await session.fromPartition(HRSS_PARTITION).cookies.get({url:new URL(TRAINING_PAGE,HRSS_ORIGIN).href});
      return cookies.some(cookie=>cookie.name==='hz_zxzj')?cookies.sort((a,b)=>(b.path?.length??0)-(a.path?.length??0)).map(cookie=>`${cookie.name}=${cookie.value}`).join('; '):undefined;
    });
    this.fetcher=options.fetcher??((url,init)=>{
      const browser=session.fromPartition(HRSS_PARTITION);
      const headers=new Headers(init.headers);
      // The source server returns HTTP 500 for Electron's Chinese application product name.
      headers.set('User-Agent',businessRequestUserAgent(browser.getUserAgent()));
      return browser.fetch(url,{...init,headers});
    });
    this.gate=new HrssRequestGate(options.minimumIntervalMs);
  }
  acceptBrowserAccessToken(value: string): void {
    if(!this.loginVisible && validCredential(value) && value.trim()!==this.credential.accessToken) {this.generations.access++;this.verifiedAccountScope=null;this.credential={...this.credential,accessToken:value.trim(),observedAt:this.now()};}
  }
  acceptBrowserCookie(value: string): void {
    if(!this.loginVisible && validCredential(value) && /^[^=;\s]+=/.test(value) && value.trim()!==this.credential.rawCookie) {this.generations.wgbt++;this.credential={...this.credential,rawCookie:value.trim(),observedAt:this.now()};}
  }
  acceptTrainingCookie(value:string):void {
    if(!this.loginVisible && validCredential(value) && /^[^=;\s]+=/.test(value) && value.trim()!==this.credential.trainingCookie) {
      this.generations.training++;this.credential={...this.credential,trainingCookie:value.trim(),observedAt:this.now()}; this.trainingSession=undefined;this.trainingSessionGeneration=undefined;
    }
  }
  browserAuthGeneration(kind:CredentialKind='access'):number|null {return this.loginVisible?null:this.generations[kind];}
  setLoginVisible(visible:boolean):void {if(visible&&!this.loginVisible)this.clearSession();this.loginVisible=visible;}
  clearTrainingCookie():void {this.generations.training++;delete this.credential.trainingCookie;this.trainingSession=undefined;this.trainingSessionGeneration=undefined;}
  clearAccessToken(): void { this.generations.access++;delete this.credential.accessToken; }
  clearCookie(): void { this.generations.wgbt++;delete this.credential.rawCookie; }
  clearSession(): void {this.sessionGeneration++;this.portalVerified=false;this.verifiedAccountScope=null;this.generations.access++;this.generations.wgbt++;this.generations.training++;this.credential={}; this.trainingSession=undefined;this.trainingSessionGeneration=undefined;}
  private credentialValue(kind:CredentialKind):string|undefined {return kind==='access'?this.credential.accessToken:kind==='wgbt'?this.credential.rawCookie:this.credential.trainingCookie;}
  private captureCredential(kind:CredentialKind):CredentialSnapshot {
    const value=this.credentialValue(kind);if(!value||this.loginVisible)throw notReady(kind);
    return {kind,generation:this.generations[kind],value};
  }
  private assertCredential(snapshot:CredentialSnapshot):void {
    if(this.loginVisible||this.generations[snapshot.kind]!==snapshot.generation||this.credentialValue(snapshot.kind)!==snapshot.value)throw changed();
  }
  private expireCredential(snapshot:CredentialSnapshot,reason='HRSS_AUTH_RESPONSE',httpStatus?:number):never {
    this.assertCredential(snapshot);
    if(snapshot.kind==='access')this.clearAccessToken();else if(snapshot.kind==='wgbt')this.clearCookie();else this.clearTrainingCookie();
    throw new AppError('SESSION_EXPIRED',snapshot.kind==='training'?'创业培训独立会话已失效，请重试以自动准备':'人社平台会话已失效，请在原站重新登录',{
      reason,credentialKind:snapshot.kind,...(httpStatus===401||httpStatus===403?{httpStatus}:{}),retryable:false,
    });
  }
  hasAccessToken(): boolean { return !!this.credential.accessToken; }
  hasCookie(): boolean { return !!this.credential.rawCookie; }
  hasTrainingCookie():boolean {return !!this.credential.trainingCookie;}
  hasValidatedTrainingSession():boolean {return !this.loginVisible&&!!this.credential.trainingCookie&&!!this.trainingSession&&this.trainingSessionGeneration===this.generations.training;}
  setTrainingSessionRecovery(recover:(signal?:AbortSignal)=>Promise<boolean>):void {this.recoverTrainingSession=recover;}
  acceptValidatedTrainingSession(cookie:string,value:HrssTrainingSession):boolean {
    if(this.loginVisible||!validCredential(cookie)||!value||!/^[A-Za-z0-9_-]{1,64}$/.test(value.organizationId)||!validCredential(value.whereKey)||value.whereKey.length>64||!validCredential(value.csrfToken))return false;
    const token=cookie.split(';').map(pair=>pair.trim()).find(pair=>pair.startsWith('hz_zxzj='))?.slice(8);
    if(token!==value.csrfToken)return false;
    this.acceptTrainingCookie(cookie);
    this.trainingSession={...value};this.trainingSessionGeneration=this.generations.training;
    return this.hasValidatedTrainingSession();
  }
  scheduleSessionWork<T>(work:(signal:AbortSignal)=>Promise<T>,signal?:AbortSignal):Promise<T> {
    // Keep the queue lease until hidden-page cleanup finishes, even after the waiting task cancels.
    return this.gate.execute('/portal/session-bootstrap',async gateSignal=>{
      const combined=new AbortController();const abort=()=>combined.abort();
      gateSignal.addEventListener('abort',abort,{once:true});signal?.addEventListener('abort',abort,{once:true});
      if(gateSignal.aborted||signal?.aborted)combined.abort();
      try{return await work(combined.signal);}finally{gateSignal.removeEventListener('abort',abort);signal?.removeEventListener('abort',abort);}
    });
  }
  hasSession(): boolean { return this.portalVerified||this.hasAccessToken()||this.hasCookie()||!!this.credential.trainingCookie; }
  // Original backend cached credentials for eight hours; that is not evidence of the server's token TTL.
  sessionExpiresAt(): undefined { return undefined; }
  exportSession(): Record<string,unknown>|null { return this.hasAccessToken()||this.hasCookie()||this.hasTrainingCookie()?{...this.credential}:null; }
  restoreSession(value: Record<string,unknown>): void {
    const restored: HrssCredential={};
    if(validCredential(value.accessToken)) restored.accessToken=value.accessToken.trim();
    if(validCredential(value.rawCookie) && /^[^=;\s]+=/.test(value.rawCookie)) restored.rawCookie=value.rawCookie.trim();
    if(validCredential(value.trainingCookie) && /^[^=;\s]+=/.test(value.trainingCookie)) restored.trainingCookie=value.trainingCookie.trim();
    if(typeof value.observedAt==='number' && Number.isFinite(value.observedAt)) restored.observedAt=value.observedAt;
    // Main-process sessionRecovery.validate performs the real read-only server check after restore.
    this.clearSession();this.loginVisible=false;this.credential=restored;
    this.trainingSession=undefined;
  }
  async requestHandlingRecords(params:Record<string,unknown>,signal?:AbortSignal):Promise<HrssListPage> {
    return this.request({id:'street-handling',path:HRSS_HANDLING_RECORD_PATH,method:'POST',identity:[]},params,signal);
  }
  async requestEmploymentHandlingRecords(params:Record<string,unknown>,signal?:AbortSignal):Promise<HrssListPage> {
    return this.request({id:'street-recognition-history',path:HRSS_EMPLOYMENT_HANDLING_PATH,method:'POST',identity:[]},params,signal);
  }
  async prepareTrainingSession(signal?:AbortSignal,forceVerify=false):Promise<HrssTrainingSession> {
    const generation=this.sessionGeneration;
    try{return await this.readTrainingSession(signal,forceVerify);}
    catch(error){
      if(signal?.aborted||generation!==this.sessionGeneration||this.loginVisible||!this.recoverTrainingSession)throw error;
      const reason=error instanceof AppError?error.details?.reason:undefined;
      const recoverable=error instanceof AppError
        ? (error.code==='SYSTEM_LOGIN_REQUIRED'&&reason==='HRSS_TRAINING_NOT_READY')
          || (error.code==='SESSION_EXPIRED'&&error.details?.credentialKind==='training')
          || ['HRSS_TRAINING_PAGE_INVALID','HRSS_TRAINING_SSO_REQUIRED'].includes(String(reason))
        : error instanceof TypeError || error instanceof Error&&/redirect|net::ERR_FAILED/.test(error.message);
      if(!recoverable)throw error;
      this.trainingSession=undefined;this.trainingSessionGeneration=undefined;
      const restored=await this.recoverTrainingSession(signal);
      if(signal?.aborted)throw new AppError('TASK_CANCELLED','回流任务已取消');
      if(generation!==this.sessionGeneration||this.loginVisible)throw changed();
      if(!restored)throw failure('创业培训独立会话暂未准备好，请稍后重试；门户登录信息已保留','HRSS_TRAINING_SSO_REQUIRED');
      return this.readTrainingSession(signal);
    }
  }
  private async readTrainingSession(signal?:AbortSignal,forceVerify=false):Promise<HrssTrainingSession> {
    if(signal?.aborted)throw new AppError('TASK_CANCELLED','回流任务已取消');
    let readStayedCurrent=true;
    if(this.readTrainingCookie){const generation=this.generations.training;const value=await this.readTrainingCookie();readStayedCurrent=generation===this.generations.training;if(readStayedCurrent){if(value)this.acceptTrainingCookie(value);else if(this.credential.trainingCookie)this.clearTrainingCookie();}}
    let credential=this.captureCredential('training');
    if(!forceVerify&&this.trainingSession&&this.trainingSessionGeneration===credential.generation) return this.trainingSession;
    return this.gate.execute(TRAINING_PAGE,async gateSignal=>{
      this.assertCredential(credential);
      const response=await this.fetcher(new URL(TRAINING_PAGE,HRSS_ORIGIN).href,{method:'GET',headers:{Cookie:credential.value,Accept:'text/html'},redirect:'manual',signal:gateSignal});
      this.assertCredential(credential);
      checkHttpTimeout(response);
      if(response.status===401||response.status===403)this.expireCredential(credential,'HRSS_AUTH_HTTP',response.status);
      if(response.status===0||response.status>=300&&response.status<400)throw failure('创业培训独立会话需要重新准备','HRSS_TRAINING_SSO_REQUIRED');
      if(!response.ok) throw failure(`创业培训查询页面读取失败（HTTP ${response.status}）`);
      const html=await response.text();this.assertCredential(credential);const $=load(html);
      const organizationId=$('form[name="editform"] input[name="BAE001"]').attr('value')??'';
      const scripts=$('script:not([src])').map((_index,node)=>$(node).text()).get().join('\n');
      const whereKey=/\bWHEREKEY\s*=\s*["']([^"'\r\n]+)["']/.exec(scripts)?.[1]??'';
      const header=/\bheadtoken\s*=\s*["']([^"'\r\n]+)["']/.exec(scripts)?.[1];
      if(this.readTrainingCookie&&readStayedCurrent){const value=await this.readTrainingCookie();this.assertCredential(credential);if(value&&value!==credential.value){this.acceptTrainingCookie(value);credential=this.captureCredential('training');}}
      const csrfToken=credential.value.split(';').map(pair=>pair.trim()).find(pair=>pair.startsWith('hz_zxzj='))?.slice(8)??'';
      if(!/^[A-Za-z0-9_-]{1,64}$/.test(organizationId) || !whereKey || whereKey.length>64 || header!=='hz_zxzj' || !validCredential(csrfToken)) {
        throw failure('创业培训查询页面信息尚未准备好，请稍后重试','HRSS_TRAINING_PAGE_INVALID');
      }
      if(gateSignal.aborted) throw new AppError('TASK_CANCELLED','回流任务已取消');
      this.assertCredential(credential);this.trainingSessionGeneration=credential.generation;this.trainingSession={organizationId,whereKey,csrfToken};return this.trainingSession;
    },signal);
  }
  async requestTrainingList(params:Record<string,unknown>,signal?:AbortSignal):Promise<HrssListPage> {
    const training=await this.prepareTrainingSession(signal);
    const credential=this.captureCredential('training');
    if(this.trainingSession!==training||this.trainingSessionGeneration!==credential.generation)throw changed();
    const configs=new Set(['jycyzjgl_cypxbt_cxjd_bljdcxjglb','jycyzjgl_cypxbt_cxjd_bjywcxjglb','jycyzjgl_cypxbt_cxjd_jbjlgshwzjzhd']);
    if(!configs.has(String(params.confid))) throw new AppError('QUERY_INVALID','该查询不属于已登记的创业培训列表或办理记录');
    return this.gate.execute('/ZXZJ/gltPage.do',async gateSignal=>{
      this.assertCredential(credential);
      const encoded=new URLSearchParams();for(const [key,value]of Object.entries(params))if(value!==undefined&&value!==null)encoded.set(key,String(value));
      const response=await this.fetcher(new URL('/ZXZJ/gltPage.do',HRSS_ORIGIN).href,{method:'POST',headers:{Accept:'application/json',Cookie:credential.value,'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8',hz_zxzj:training.csrfToken},body:encoded.toString(),redirect:'error',signal:gateSignal});
      this.assertCredential(credential);
      checkHttpTimeout(response);
      if(response.status===401 || response.status===403) this.expireCredential(credential,'HRSS_AUTH_HTTP',response.status);
      if(!response.ok) throw failure(`创业培训列表请求失败（HTTP ${response.status}）`);
      // This legacy controller serves valid JSON as text/html. Validate the envelope before deciding it is a login page.
      let body:unknown;try{body=await response.json();}catch(error){
        this.assertCredential(credential);
        if(gateSignal.aborted || isHrssRequestTimeout(error)) throw error;
        if(/text\/html/i.test(response.headers.get('content-type')??''))throw failure('创业培训返回了非预期HTML，请在原站核对查询页面','HRSS_UNEXPECTED_HTML');
        throw failure('创业培训未返回有效的列表数据','HRSS_INVALID_JSON');
      }
      this.assertCredential(credential);
      if(gateSignal.aborted)throw new AppError('TASK_CANCELLED','回流任务已取消');
      if(object(body) && (body.FHZ==='CSRF'||body.FHZ==='-1'))this.expireCredential(credential,'HRSS_TRAINING_CSRF');
      if(object(body) && body.FHZ!==undefined && String(body.FHZ)!=='1')throw failure('创业培训未返回成功的列表结果');
      if(object(body) && validCredential(body.hz_zxzj)) training.csrfToken=body.hz_zxzj;
      try{return decodeHrssList(body,'rows');}catch(error){if(error instanceof AppError&&error.code==='SESSION_EXPIRED')this.expireCredential(credential);throw error;}
    },signal);
  }
  async clearBrowserSession(): Promise<void> { this.clearSession(); await session.fromPartition(HRSS_PARTITION).clearStorageData(); }
  async request(source: HrssListSource,params: Record<string,unknown>,signal?:AbortSignal,countOnly=false,expectedTotal?:number): Promise<HrssListPage> {
    if(source.pagination==='training')throw new AppError('QUERY_INVALID','创业培训必须使用其独立会话查询');
    const path=countOnly?source.countPath:source.path;
    const method=countOnly?'GET':source.method;
    if(!path || this.allowed.get(path)!==method) throw new AppError('QUERY_INVALID','该接口不属于已登记的人社列表接口');
    const isWgbt=source.pagination==='wgbt';
    const credential=this.captureCredential(isWgbt?'wgbt':'access');
    const headers: Record<string,string>={Accept:'application/json'};
    if(isWgbt) headers.Cookie=credential.value;
    else headers['Access-Token']=credential.value;
    const url=new URL(path,HRSS_ORIGIN);
    if(url.origin!==HRSS_ORIGIN) throw new AppError('QUERY_INVALID','人社接口地址无效');
    const init: RequestInit={method,headers,redirect:'error'};
    const encoded=new URLSearchParams();
    for(const [key,value] of Object.entries(params)) if(value!==undefined && value!==null) encoded.set(key,Array.isArray(value)?JSON.stringify(value):String(value));
    if(method==='GET') url.search=encoded.toString();
    else if(isWgbt) { headers['Content-Type']='application/x-www-form-urlencoded;charset=UTF-8'; init.body=encoded.toString(); }
    else { headers['Content-Type']='application/json'; init.body=JSON.stringify(params); }
    return this.gate.execute(path,async gateSignal=>{
      this.assertCredential(credential);
      let response:Response;
      try { response=await this.fetcher(url.href,{...init,signal:gateSignal}); }
      catch(error) {this.assertCredential(credential); if(gateSignal.aborted || isHrssRequestTimeout(error)) throw error; throw new AppError('REMOTE_REQUEST_FAILED','连接人社平台失败，请检查网络和原站登录状态',undefined,{cause:error}); }
      this.assertCredential(credential);
      checkHttpTimeout(response);
      // The source Axios handler rejects a forbidden module without logging the
      // common access-token out. Other credential families retain their rules.
      if(response.status===403&&credential.kind==='access')throw new AppError('REMOTE_REQUEST_FAILED','人社平台拒绝访问该业务，请核对原系统账号权限',{
        reason:'HRSS_ACCESS_DENIED',credentialKind:'access',httpStatus:403,retryable:false,
      });
      if(response.status===401 || response.status===403) {
        this.expireCredential(credential,'HRSS_AUTH_HTTP',response.status);
      }
      if(!response.ok) throw new AppError('REMOTE_REQUEST_FAILED',`人社列表请求失败（HTTP ${response.status}）`);
      let body:unknown;
      try { body=await response.json(); } catch(error) {
        this.assertCredential(credential);
        if(gateSignal.aborted || isHrssRequestTimeout(error)) throw error;
        if(/text\/html/i.test(response.headers.get('content-type')??''))throw failure('人社平台返回了非预期HTML，请在原站核对查询页面','HRSS_UNEXPECTED_HTML');
        throw failure('人社平台未返回有效的列表数据','HRSS_INVALID_JSON');
      }
      this.assertCredential(credential);
      if(gateSignal.aborted) throw new AppError('TASK_CANCELLED','回流任务已取消');
      try { return decodeHrssList(body,isWgbt?'rows':'records',countOnly,source.countPath?expectedTotal:undefined); }
      catch(error) { if(error instanceof AppError && error.code==='SESSION_EXPIRED') this.expireCredential(credential); throw error; }
    },signal);
  }
  async validateSession(signal:AbortSignal):Promise<{displayName:string}> {
    if(this.loginVisible)throw notReady('access');
    const generation=this.sessionGeneration;
    const credentialGenerations={...this.generations};
    const current=()=>{if(this.loginVisible||generation!==this.sessionGeneration)throw changed();};
    return this.runPortalCheck(async gateSignal=>{
      current();
      const response=await this.fetcher(HRSS_ORIGIN+HRSS_PORTAL_SESSION_PATH,{
        method:'POST',headers:{Accept:'application/json','Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'},
        body:'',redirect:'error',signal:gateSignal,
      });
      current();if(gateSignal.aborted)throw new AppError('TASK_CANCELLED','登录检测已取消');checkHttpTimeout(response);
      const expired=():never=>{
        // Background SSO can establish a new business login while this portal check is in flight.
        if((Object.keys(credentialGenerations) as CredentialKind[]).some(kind=>credentialGenerations[kind]!==this.generations[kind]))throw changed();
        this.clearSession();throw new AppError('SESSION_EXPIRED','人社门户会话已失效，请在原站重新登录',{reason:'HRSS_PORTAL_SESSION_EXPIRED',...(response.status===401||response.status===403?{httpStatus:response.status}:{}),retryable:false});
      };
      if(response.status===401||response.status===403)expired();
      if(!response.ok)throw failure(`人社门户登录校验失败（HTTP ${response.status}）`,'HRSS_PORTAL_SESSION_UNVERIFIED');
      let body:unknown;
      try{body=await response.json();}catch(error){current();if(gateSignal.aborted||isHrssRequestTimeout(error))throw error;throw failure('人社门户未返回有效的登录信息','HRSS_PORTAL_SESSION_UNVERIFIED');}
      current();
      if(gateSignal.aborted)throw new AppError('TASK_CANCELLED','登录检测已取消');
      if(object(body)&&(body.code===401||body.code==='401'||body.code===403||body.code==='403'))expired();
      const user=object(body)&&object(body.data)?body.data.curUserAccount:undefined;
      // HTML, a successful HTTP status, cookies, and a loaded portal shell are not login proof.
      if(!object(body)||body.serviceSuccess!==true||!object(user)||!validCredential(user.loginId)||!validCredential(user.userId)||user.userName==='未登录'){
        this.portalVerified=false;
        throw failure('人社门户登录信息尚未确认，请稍后重新检测','HRSS_PORTAL_SESSION_UNVERIFIED');
      }
      this.verifiedAccountScope=createHash('sha256').update(JSON.stringify(['hrss-account-v1',user.userId,user.loginId])).digest('hex');
      this.portalVerified=true;
      return {displayName:'广东人社门户会话'};
    },signal);
  }

  /** The portal's 10-second network budget starts when its shared-queue turn starts, not behind a long list read. */
  private async runPortalCheck<T>(work:(signal:AbortSignal)=>Promise<T>,callerSignal:AbortSignal):Promise<T> {
    if(callerSignal.aborted)throw new AppError('TASK_CANCELLED','登录检测已取消');
    const cancellation=new AbortController();
    // SessionRecovery supplies an automatic deadline; it must not expire a queued probe. Explicit cancellation remains immediate.
    const onCallerAbort=()=>{if(callerSignal.reason?.name!=='TimeoutError')cancellation.abort(callerSignal.reason);};
    callerSignal.addEventListener('abort',onCallerAbort,{once:true});
    try{return await this.gate.execute(HRSS_PORTAL_SESSION_PATH,async gateSignal=>{
      const active=new AbortController();let timer:ReturnType<typeof setTimeout>,onAbort:()=>void;
      const interruption=new Promise<never>((_resolve,reject)=>{
        const stop=(error:AppError)=>{reject(error);active.abort(error);};
        onAbort=()=>stop(new AppError('TASK_CANCELLED','登录检测已取消'));
        gateSignal.addEventListener('abort',onAbort,{once:true});
        timer=setTimeout(()=>stop(failure('人社门户登录校验暂时超时，已保留会话','HRSS_PORTAL_SESSION_UNVERIFIED')),10_000);
      });
      try{return await Promise.race([work(active.signal),interruption]);}
      finally{clearTimeout(timer!);gateSignal.removeEventListener('abort',onAbort!);}
    },cancellation.signal);}finally{callerSignal.removeEventListener('abort',onCallerAbort);}
  }
}
