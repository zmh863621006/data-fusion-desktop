import { createHash } from 'node:crypto';
import { AppError } from '../../core/errors/app-error';
import type { QueryContext, QueryPage } from '../../core/query/types';
import type { HrssClient } from './client';
import type { HrssListSource, HrssMatterDefinition } from './catalog';
import { WGBT_LIST_CONDITION } from './wgbt-condition';
import { hrssDateBasis, hrssDefaultDateFilters, validateHrssDateFilters } from '../../core/hrss/date-filters';
import { hrssListDateParameters } from './date-fields';
import { enrichHrssStreetRecord, type HrssStreetHandlingClient } from './street';
import { hrssStreetSubsidyBusType, isHrssEmploymentHandlingMatter } from '../../core/hrss/handling-records';
import { enrichHrssEmploymentRecord, type HrssEmploymentHandlingClient } from './employment-handling';
import { buildTrainingListParameters, enrichTrainingRecord, projectTrainingListRecord } from './training';
import { isExhaustedHrssTimeout } from './request-gate';
import { hrssSubsidyBusinessId } from '../../core/hrss/subsidy-identity';
import { markHandlingCache, readCachedHandling } from '../../core/query/handling-cache';
import { hrssHandlingCacheFingerprint, hrssHandlingCacheKey } from './handling-cache';

const PAGE_SIZE=200;
const MAX_ROWS=200_000;
const MAX_PAGES=10_000;
const checkCancelled=(signal?:AbortSignal)=>{if(signal?.aborted) throw new AppError('TASK_CANCELLED','回流任务已取消');};
const invalid=(message:string)=>new AppError('QUERY_INVALID',message);
const completeness=(message:string)=>new AppError('REMOTE_REQUEST_FAILED',`${message}，未保存本次结果`,{retryable:false});
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
export function hrssLocalDate(now:number):string {return new Date(now+8*60*60_000).toISOString().slice(0,10);}
function validDate(value:unknown):value is string {if(typeof value!=='string'||!datePattern.test(value)) return false;const d=new Date(`${value}T00:00:00Z`);return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;}
function text(value:unknown):string {return typeof value==='string'?value.trim():typeof value==='number'&&Number.isFinite(value)?String(value):typeof value==='boolean'?String(value):'';}
function stripMarkup(value:string):string {return value.replace(/<[^>]*>/g,'').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').trim();}

/** No raw record spread: undeclared fields, attachments, server tokens and nested objects are excluded. */
export function projectHrssListRecord(definition:HrssMatterDefinition,source:HrssListSource,raw:Record<string,unknown>):Record<string,unknown> {
  const result:Record<string,unknown>={};
  for(const column of definition.columns) {
    if(column.key==='listSource') continue;
    const candidate=column.sources.find(key=>text(raw[key])!=='');
    result[column.key]=candidate?stripMarkup(text(raw[candidate])):'';
  }
  if(source.pagination==='wgbt' && typeof raw.ACTION==='string' && !text(raw.AAB004) && !text(raw.unitName)) {
    // Original ACTION contains display HTML; keep its visible unit text, never links/scripts.
    result.unitName=stripMarkup(raw.ACTION).replace(/[\r\n\t]+/g,' ').trim();
  }
  const identity=source.identity.find(keys=>keys.every(key=>text(result[key])!=='' && !/[*＊]/.test(text(result[key]))));
  const sourceBusinessId=hrssStreetSubsidyBusType(definition.id)?hrssSubsidyBusinessId(raw.bzd417):undefined;
  if(!identity&&!sourceBusinessId) throw completeness('列表记录缺少可稳定识别的业务编号');
  if(sourceBusinessId) result.sourceBusinessId=sourceBusinessId;
  result.recordKey=createHash('sha256').update(JSON.stringify([source.id,...(identity?identity.map(key=>[key,text(result[key])]):[['sourceBusinessId',sourceBusinessId]])])).digest('hex');
  result.listSource=source.id==='review'?'审核列表':source.id==='registration'?'查询列表':source.id==='training-progress'?'办理进度列表':source.id==='training-completed'?'已办业务列表':'业务列表';
  return result;
}

export function buildHrssListParameters(source:HrssListSource,page:number,now:number,overrides:Record<string,unknown>={}):Record<string,unknown> {
  if(source.pagination==='training') throw invalid('创业培训列表需要独立会话与原站加密查询条件');
  if(source.pagination==='wgbt') return {confid:'bxfh_ycxkgbz_jdcx_bljbcx_blywjdcxjglb',whereCls:WGBT_LIST_CONDITION,rowstart:page,pageSize:PAGE_SIZE};
  if(source.pagination==='tracking') {
    const today=hrssLocalDate(now);
    return {...source.params,bae003:source.params?.bdca42==='103'?[`${today.slice(0,7)}-01 00:00:00`,new Date(now+8*60*60_000).toISOString().slice(0,19).replace('T',' ')]:[null,null],...overrides,pagenum:page,pagesize:PAGE_SIZE};
  }
  return {...source.params,...overrides,current:page,size:PAGE_SIZE};
}

type HrssQueryClient=Pick<HrssClient,'request'> & Partial<HrssStreetHandlingClient> & Partial<HrssEmploymentHandlingClient> & Partial<Pick<HrssClient,'prepareTrainingSession'|'requestTrainingList'>>;
type CollectionRange = { startDate: string; endDate: string; partial?: boolean };
export type HrssLedgerPage = QueryPage & { skippedRecordCount?: number; collectionRanges?: CollectionRange[] };

/** Keep source filters intact while limiting each request to one natural calendar month. */
function monthRanges(startDate: string, endDate: string): CollectionRange[] {
  const result: CollectionRange[] = [];
  let start = Date.parse(`${startDate}T00:00:00Z`);
  const end = Date.parse(`${endDate}T00:00:00Z`);
  while (start <= end) {
    if (result.length >= MAX_PAGES) throw invalid('查询日期范围过大，请缩小范围');
    const next = new Date(start); next.setUTCDate(1); next.setUTCMonth(next.getUTCMonth() + 1);
    const stop = Math.min(end, next.getTime() - 86_400_000);
    result.push({ startDate: new Date(start).toISOString().slice(0,10), endDate: new Date(stop).toISOString().slice(0,10) });
    start = next.getTime();
  }
  return result;
}

export async function queryHrssLedger(client:HrssQueryClient,definition:HrssMatterDefinition,context:QueryContext,now=Date.now()):Promise<HrssLedgerPage> {
  checkCancelled(context.signal);
  const busType=hrssStreetSubsidyBusType(definition.id),isEmployment=isHrssEmploymentHandlingMatter(definition.id);
  const unsupportedHandling=definition.collectionMode==='handling' && definition.id!=='startup-training' && !busType&&!isEmployment;
  if(definition.queryAvailable===false || unsupportedHandling) throw invalid('请先登录原系统核对该事项的办理记录查询；当前未发起回流');
  if(context.page!==1) throw invalid('人社台账一次完整回流，请从第一页开始');
  validateHrssDateFilters(context.filters);
  const dates={...hrssDefaultDateFilters(definition.id,now),...context.filters};
  const start=String(dates.startDate),end=String(dates.endDate);
  const isTraining=definition.id==='startup-training',hasHandling=Boolean(busType)||isTraining||isEmployment;
  if(isTraining&&(!client.prepareTrainingSession||!client.requestTrainingList))throw invalid('创业培训独立会话查询尚未初始化');
  const result=new Map<string,Record<string,unknown>>();
  const ranges:CollectionRange[]=definition.id!=='unemployment'&&hrssDateBasis(definition.id)?monthRanges(start,end):[];
  let currentRange:CollectionRange|undefined,fetched=0,requests=0,duplicates=0,blankAcceptance=0,skippedRecords=0,timeoutSkipped=0,historyRows=0;
  let stopped=false,trainingUnavailable=false,rowLimitAfterPage=false;
  const sourceCanonicalKeys=new Map<string,string>();
  const warnings=new Set<string>(),limitError=new Error('HRSS_COLLECTION_LIMIT');
  const notify=(message:string)=>context.onProgress?.({current:fetched,message});
  const partial=(kind:string,message:string)=>{
    if(currentRange)currentRange.partial=true;
    const key=JSON.stringify([currentRange?.startDate,currentRange?.endDate,kind]);
    if(!warnings.has(key)){warnings.add(key);notify(message);}
  };
  const terminal=(error:unknown)=>{
    checkCancelled(context.signal);
    if(error instanceof AppError&&(['TASK_CANCELLED','SESSION_EXPIRED','SYSTEM_LOGIN_REQUIRED','QUERY_INVALID','REMOTE_RATE_LIMITED','LICENSE_INVALID','LICENSE_EXPIRED'].includes(error.code)
      || ['HRSS_SESSION_CHANGED','QUERY_CHECKPOINT_SESSION_CHANGED','QUERY_HANDLING_CACHE_SESSION_CHANGED','HRSS_ACCESS_DENIED'].includes(String(error.details?.reason))
      || [401,403,429].includes(Number(error.details?.httpStatus))
      || /\bHTTP\s+(?:401|403|429)\b/.test(error.message)))throw error;
  };
  const skipTimeout=(error:unknown,label:string)=>{
    terminal(error);
    if(!isExhaustedHrssTimeout(error))throw error;
    timeoutSkipped++;
    if(currentRange)currentRange.partial=true;
    notify(`${label}：请求尝试 5 次仍超时，已跳过，继续回流`);
    console.warn('人社回流跳过超时请求',{matterId:definition.id,scope:label,attempts:5});
  };
  const takeRequest=()=>{
    checkCancelled(context.signal);
    if(requests>=MAX_PAGES){stopped=true;partial('request-limit','已达到本次请求保护上限，保留已获取记录');throw limitError;}
    requests++;
  };
  const beforeList=()=>{
    if(fetched>=MAX_ROWS){stopped=true;partial('row-limit','已达到本次记录保护上限，保留已获取记录');throw limitError;}
    takeRequest();
  };
  const takeRows=(rows:Record<string,unknown>[])=>{
    const available=Math.max(0,MAX_ROWS-fetched),limit=Math.min(available,PAGE_SIZE),accepted=rows.slice(0,limit);
    if(rows.length>limit){
      skippedRecords+=rows.length-limit;
      partial('row-limit','原站返回记录超过本次分页或数据保护范围，已保留范围内记录');
      if(rows.length>available)rowLimitAfterPage=true;
    }
    fetched+=accepted.length;
    return accepted;
  };
  const checkHistoryRows=(page:{rows:Record<string,unknown>[];total:number})=>{
    historyRows+=Array.isArray(page.rows)?page.rows.length:0;
    if(historyRows>MAX_ROWS){stopped=true;partial('history-limit','已达到本次办理记录保护上限，保留已完整获取的办件');throw limitError;}
    return page;
  };
  const historyClient:HrssStreetHandlingClient={requestHandlingRecords:async(params,signal)=>{
    if(!client.requestHandlingRecords)throw invalid('街道办办理记录查询尚未初始化');
    takeRequest();return checkHistoryRows(await client.requestHandlingRecords(params,signal));
  }};
  const employmentClient:HrssEmploymentHandlingClient={requestEmploymentHandlingRecords:async(params,signal)=>{
    if(!client.requestEmploymentHandlingRecords)throw invalid('街道办认定审核记录查询尚未初始化');
    takeRequest();return checkHistoryRows(await client.requestEmploymentHandlingRecords(params,signal));
  }};
  const trainingClient={requestTrainingList:async(params:Record<string,unknown>,signal?:AbortSignal)=>{
    takeRequest();return checkHistoryRows(await client.requestTrainingList!(params,signal));
  }};
  let trainingSession:Awaited<ReturnType<HrssClient['prepareTrainingSession']>>|undefined;
  const prepareTraining=async()=>{
    if(!isTraining||trainingSession)return true;
    try{takeRequest();trainingSession=await client.prepareTrainingSession!(context.signal);checkCancelled(context.signal);return true;}
    catch(error){if(error===limitError)return false;skipTimeout(error,`${definition.name}：读取查询页面`);trainingUnavailable=true;return false;}
  };
  const sameProjection=(row:Record<string,unknown>,previous:Record<string,unknown>)=>Object.keys(row)
    .filter(key=>!['handlingRecordCount','handlingRecordStatus'].includes(key)).every(key=>row[key]===previous[key]);
  const saveRow=async(row:Record<string,unknown>,raw:Record<string,unknown>,source:HrssListSource,segment:Map<string,Record<string,unknown>>)=>{
    const cacheKey=hrssHandlingCacheKey(definition,source,raw);
    if(cacheKey)row={...row,handlingCacheKey:cacheKey};
    const sourceId=hrssSubsidyBusinessId(row.sourceBusinessId),canonical=sourceId?sourceCanonicalKeys.get(sourceId):undefined;
    if(canonical&&canonical!==row.recordKey)row={...row,recordKey:canonical};
    const key=String(row.recordKey),previous=result.get(key);
    if(previous){
      duplicates++;
      if(row.sourceBusinessId&&previous.sourceBusinessId&&row.sourceBusinessId!==previous.sourceBusinessId){skippedRecords++;partial('identity-conflict','个别办件的申请编号与源业务编号冲突，已跳过冲突记录');return;}
      if(sameProjection(row,previous)){segment.set(key,previous);return;}
    }
    if(hasHandling){
      try{
        if(isTraining&&source.id==='training-progress'&&context.handlingCache?.invalidate){
          // Progress and completed grids use different ledger keys for the same CDB041.
          // Seeing it reopened must invalidate its former completed-grid cache as well.
          const completedSource=definition.sources.find(item=>item.id==='training-completed');
          if(completedSource){
            const completedKey=String(projectHrssListRecord(definition,completedSource,row).recordKey);
            await context.handlingCache.invalidate(completedKey);checkCancelled(context.signal);
          }
        }
        const fingerprint=hrssHandlingCacheFingerprint(definition,source,raw,row);
        const cached=await readCachedHandling(row,fingerprint,context.handlingCache,context.signal,previous);
        if(cached)row=cached;
        else{
          const handling=isTraining&&trainingSession?await enrichTrainingRecord(trainingClient,source,raw,trainingSession,context.signal)
            :isEmployment?await enrichHrssEmploymentRecord(employmentClient,raw,context.signal)
            :await enrichHrssStreetRecord(historyClient,raw,busType!,context.signal);
          Object.assign(row,handling);
          markHandlingCache(row,fingerprint);
        }
      }catch(error){
        terminal(error);
        if(error!==limitError&&error instanceof AppError&&error.code==='REMOTE_TIMEOUT'&&!isExhaustedHrssTimeout(error))throw error;
        if(isExhaustedHrssTimeout(error))skipTimeout(error,`${definition.name}：办理记录`);
        skippedRecords++;
        partial('handling-missing','个别办件的办理记录暂未完整取得，已跳过该办件并保留既有完整历史');
        return;
      }
    }
    checkCancelled(context.signal);result.set(key,row);segment.set(key,row);
    if(sourceId)sourceCanonicalKeys.set(sourceId,key);
  };
  const finish=():HrssLedgerPage=>{
    checkCancelled(context.signal);
    const rows=[...result.values()],partialRanges=ranges.filter(range=>range.partial).length;
    const note=definition.id==='unemployment'?`（实际获取 ${fetched} 条，合并重复 ${duplicates} 条${blankAcceptance?`，跳过空受理编号 ${blankAcceptance} 条`:''}）`:duplicates?`（合并重复 ${duplicates} 条）`:'';
    const warning=(timeoutSkipped?`；超时请求已尝试 5 次后跳过 ${timeoutSkipped} 项`:'')+(skippedRecords?`；跳过无法完整取得的记录 ${skippedRecords} 条`:'')
      +(partialRanges?`；${partialRanges} 个日期分段存在少量缺项`:'');
    const partialResult=Boolean(timeoutSkipped||skippedRecords||partialRanges||stopped);
    context.onProgress?.({current:rows.length,total:rows.length,message:`${definition.name}：${partialResult?'回流结束':hasHandling?'列表及办理记录回流完成':'列表回流完成'}，共 ${rows.length} 条${note}${warning}${partialResult?'，本批次结果含缺项，已保留成功记录':''}`});
    return{rows,page:1,pageSize:Math.max(rows.length,1),total:rows.length,...(timeoutSkipped?{skippedRequestCount:timeoutSkipped}:{}),
      ...(skippedRecords?{skippedRecordCount:skippedRecords}:{}),...(ranges.length?{collectionRanges:ranges}:{} )};
  };
  const countSource=async(source:HrssListSource,overrides:Record<string,unknown>,label:string)=>{
    beforeList();notify(`${label}：正在查询记录总数`);
    const count=await client.request(source,overrides,context.signal,true);checkCancelled(context.signal);
    if(!Number.isSafeInteger(count.total)||count.total<0)throw completeness('原站记录总数无效');
    return count.total;
  };
  const processSource=async(source:HrssListSource,range:CollectionRange|undefined,segment:Map<string,Record<string,unknown>>)=>{
    const label=range?`${definition.name}（${range.startDate}至${range.endDate}）`:definition.name;
    const overrides=hrssListDateParameters(definition.id,source.id,range?.startDate??start,range?.endDate??end);
    let plannedPages:number|undefined,referenceTotal:number|undefined;
    if(source.countPath){
      try{referenceTotal=await countSource(source,overrides,label);plannedPages=Math.ceil(referenceTotal/PAGE_SIZE);}
      catch(error){if(error===limitError)return;skipTimeout(error,`${label}：查询总数`);return;}
      if(plannedPages===0)return;
    }
    const fingerprints=new Set<string>();
    for(let page=1;page<=MAX_PAGES&&!stopped;page++){
      let response:{rows:Record<string,unknown>[];total:number};
      try{
        beforeList();notify(`${label}：正在获取第 ${page} 页，已获取 ${fetched} 条`);
        response=source.pagination==='training'&&trainingSession
          ?await client.requestTrainingList!(buildTrainingListParameters(source,page,range?.startDate??start,range?.endDate??end,trainingSession),context.signal)
          :await client.request(source,buildHrssListParameters(source,page,now,overrides),context.signal,false,referenceTotal);
      }catch(error){
        if(error===limitError)return;
        skipTimeout(error,`${label}：第 ${page} 页`);
        if(plannedPages===undefined||page>=plannedPages)return;
        continue;
      }
      checkCancelled(context.signal);
      if(!Array.isArray(response.rows))throw completeness('原站列表结构无效');
      const validTotal=Number.isSafeInteger(response.total)&&response.total>=0;
      if(!validTotal)partial('invalid-total',`${label}：原站总数暂不可用，按实际列表保留记录`);
      if(validTotal){
        if(referenceTotal!==undefined&&response.total!==referenceTotal)partial('total-changed',`${label}：原站总数有变化，继续保留有效记录`);
        referenceTotal??=response.total;
        plannedPages=Math.max(plannedPages??1,Math.ceil(response.total/PAGE_SIZE),1);
        if(response.total>MAX_ROWS)partial('total-limit',`${label}：原站记录超过本次保护范围，将保留已获取记录`);
        const expected=Math.min(PAGE_SIZE,Math.max(0,response.total-(page-1)*PAGE_SIZE));
        if(response.rows.length!==expected)partial('short-page',`${label}：原站分页数量有波动，继续保留有效记录`);
      }
      const rawRows=takeRows(response.rows),projected:Array<{row:Record<string,unknown>;raw:Record<string,unknown>}>=[];
      for(const raw of rawRows){
        try{
          if(!raw||typeof raw!=='object'||Array.isArray(raw))throw completeness('原站列表记录无效');
          projected.push({raw,row:projectHrssListRecord(definition,source,source.pagination==='training'?projectTrainingListRecord(source,raw):raw)});
        }catch(error){terminal(error);skippedRecords++;partial('bad-row',`${label}：个别列表记录缺少有效编号或字段，已跳过`);}
      }
      const fingerprint=JSON.stringify(projected.map(item=>String(item.row.recordKey)).sort());
      if(projected.length&&fingerprints.has(fingerprint)){duplicates+=projected.length;partial('repeat-page',`${label}：原站返回重复分页，已停止该分段并保留成功记录`);return;}
      if(projected.length)fingerprints.add(fingerprint);
      for(let index=0;index<projected.length;index++){
        if(stopped){skippedRecords+=projected.length-index;break;}
        await saveRow(projected[index].row,projected[index].raw,source,segment);
      }
      if(rowLimitAfterPage)stopped=true;
      notify(`${label}：已获取 ${fetched} 条，已保留 ${result.size} 条${hasHandling?'办件':'记录'}`);
      if(stopped)return;
      if(plannedPages!==undefined&&page>=plannedPages)return;
      if(!response.rows.length){if(plannedPages!==undefined&&page<plannedPages)partial('early-end',`${label}：原站提前返回空页，已保留成功记录`);return;}
      if(!projected.length){partial('unusable-page',`${label}：该页缺少可用记录，已停止该分段`);return;}
      if(plannedPages===undefined&&response.rows.length<PAGE_SIZE)return;
    }
  };
  const restore=(cached:Record<string,unknown>[],segment:Map<string,Record<string,unknown>>)=>{
    if(fetched+cached.length>MAX_ROWS){stopped=true;partial('cached-limit','已保存分段超过本次记录保护上限，保留已恢复记录');return;}
    for(let row of cached){
      checkCancelled(context.signal);
      if(typeof row.recordKey!=='string'||!/^[a-f0-9]{64}$/.test(row.recordKey))throw completeness('已保存的采集记录缺少稳定业务编号');
      if(hasHandling&&(!Array.isArray(row.handlingRecords)||!['collected','skipped-pending'].includes(String(row.handlingRecordStatus))))throw completeness('已保存的办件缺少完整办理记录');
      const sourceId=hrssSubsidyBusinessId(row.sourceBusinessId),canonical=sourceId?sourceCanonicalKeys.get(sourceId):undefined;
      if(canonical&&canonical!==row.recordKey)row={...row,recordKey:canonical};
      const key=String(row.recordKey);
      if(result.has(key))duplicates++;
      result.set(key,row);segment.set(key,row);
      if(sourceId)sourceCanonicalKeys.set(sourceId,key);
    }
    fetched+=cached.length;
  };
  if(definition.id==='unemployment'){
    if(!validDate(start)||!validDate(end)||start>end)throw invalid('失业登记查询日期范围无效');
    const from=Date.parse(`${start}T00:00:00Z`),to=Date.parse(`${end}T00:00:00Z`);
    if((to-from)/86_400_000>3_660)throw invalid('查询日期范围超过十年，请缩小范围');
    for(let day=from;day<=to&&!stopped;day+=86_400_000){
      const date=new Date(day).toISOString().slice(0,10),range:CollectionRange={startDate:date,endDate:date};ranges.push(range);currentRange=range;
      const source=definition.sources[0],label=`${definition.name}（${date}）`,dailyRows=new Map<string,Record<string,unknown>>();
      const cached=await context.checkpoint?.load(date);checkCancelled(context.signal);
      if(cached!==null&&cached!==undefined){restore(cached,dailyRows);notify(`${label}：已恢复完整采集结果，累计 ${result.size} 条`);continue;}
      const params={bce089Start:date,bce089End:date,aac004:'',bae085:'01',bae001:'163374',bbd068:'01'};
      let referenceTotal:number;
      try{referenceTotal=await countSource(source,params,label);}catch(error){if(error===limitError)break;skipTimeout(error,`${label}：查询总数`);continue;}
      const pages=Math.ceil(referenceTotal/PAGE_SIZE),fingerprints=new Set<string>();
      for(let page=1;page<=pages&&!stopped;page++){
        let response:{rows:Record<string,unknown>[];total:number};
        try{beforeList();notify(`${label}：正在获取第 ${page}/${pages} 页，已获取 ${fetched} 条`);response=await client.request(source,buildHrssListParameters(source,page,now,params),context.signal,false,referenceTotal);}
        catch(error){if(error===limitError)break;skipTimeout(error,`${label}：第 ${page} 页`);continue;}
        checkCancelled(context.signal);
        if(!Array.isArray(response.rows))throw completeness('原站列表结构无效');
        if(response.total!==referenceTotal||response.rows.length!==Math.min(PAGE_SIZE,Math.max(0,referenceTotal-(page-1)*PAGE_SIZE)))partial('daily-page',`${label}：原站数量有波动，按受理编号保留有效记录`);
        const rawRows=takeRows(response.rows),keys:string[]=[];
        for(const raw of rawRows){
          if(!raw||typeof raw!=='object'||Array.isArray(raw)||!text(raw.bce076)){blankAcceptance++;skippedRecords++;partial('daily-row',`${label}：个别记录缺少受理编号，已跳过`);continue;}
          try{const row=projectHrssListRecord(definition,source,raw),key=String(row.recordKey);keys.push(key);if(result.has(key))duplicates++;result.set(key,row);dailyRows.set(key,row);}
          catch(error){terminal(error);skippedRecords++;partial('daily-row',`${label}：个别记录缺少有效编号，已跳过`);}
        }
        if(rowLimitAfterPage)stopped=true;
        const fingerprint=JSON.stringify(keys.sort());
        if(keys.length&&fingerprints.has(fingerprint)){partial('daily-repeat',`${label}：原站返回重复分页，已停止当天查询并保留成功记录`);break;}
        if(keys.length)fingerprints.add(fingerprint);
        notify(`${label}：已获取 ${fetched} 条，按受理编号合并后 ${result.size} 条`);
      }
      checkCancelled(context.signal);
      if(!range.partial&&!stopped)await context.checkpoint?.save(date,[...dailyRows.values()]);
      checkCancelled(context.signal);
    }
  }else if(ranges.length){
    for(let index=0;index<ranges.length;index++){
      const range=ranges[index];currentRange=range;
      if(stopped||trainingUnavailable){range.partial=true;continue;}
      const monthlyRows=new Map<string,Record<string,unknown>>(),cached=await context.checkpoint?.load(range.startDate);checkCancelled(context.signal);
      if(cached!==null&&cached!==undefined){restore(cached,monthlyRows);notify(`${definition.name}（${range.startDate}至${range.endDate}）：已恢复完整分月结果`);continue;}
      if(!await prepareTraining()){range.partial=true;continue;}
      for(const source of definition.sources){if(stopped)break;await processSource(source,range,monthlyRows);}
      checkCancelled(context.signal);
      if(!range.partial&&!stopped)await context.checkpoint?.save(range.startDate,[...monthlyRows.values()]);
      checkCancelled(context.signal);
    }
  }else{
    if(await prepareTraining())for(const source of definition.sources){if(stopped)break;await processSource(source,undefined,new Map());}
  }
  return finish();
}
