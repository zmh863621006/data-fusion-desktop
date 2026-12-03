import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import JSZip from 'jszip';
import type { DatabaseDriver } from '../core/storage/database';
import { NodeSqliteDriver } from '../core/storage/database';
import type { LocalBackupEntry, LocalMaintenanceState, RestorePreview } from '../core/maintenance/types';

const DAY=86_400_000, MAX_ARCHIVE=512*1024*1024;
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const missing=(e:unknown)=>(e as NodeJS.ErrnoException).code==='ENOENT';
const version=(v:unknown)=>typeof v==='string'&&/^\d+\.\d+\.\d+$/.test(v)?v.split('.').map(Number):null;
const newer=(a:string,b:string)=>{const x=version(a),y=version(b);if(!x||!y)return true;for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i];return false;};
interface Manifest {schema:1;id:string;createdAt:number;version:string;sha256:string;records:number;tasks:number;exports:Array<{taskId:string;entry:string;name:string;sha256:string}>}
interface Options {userDataPath:string;exportDirectory:string;version:string;database:DatabaseDriver;busy():boolean;authorize():Promise<unknown>;now?:()=>number;}
async function plain(path:string){if((await fs.lstat(path)).isSymbolicLink())throw new Error('资料目录或文件不能是链接');}
async function inside(root:string,path:string){
 const base=resolve(root),target=resolve(path);if(target!==base&&!target.startsWith(base+sep))throw new Error('资料文件目录无效');
 let current=target;while(true){await plain(current);if(current===base)break;current=dirname(current);}
}
async function removePreview(root:string,folder:string){
 if(dirname(resolve(folder))!==resolve(root)||!/^restore-[a-f0-9-]{36}$/.test(basename(folder)))throw new Error('恢复暂存目录无效');
 await inside(root,folder);await fs.rm(resolve(folder),{recursive:true,force:true});
}
function validManifest(value:unknown):asserts value is Manifest {
 const m=value as Manifest;
 if(!m||m.schema!==1||typeof m.id!=='string'||!/^[a-f0-9-]{36}$/.test(m.id)||!Number.isFinite(m.createdAt)
  ||!version(m.version??'')||!/^[a-f0-9]{64}$/.test(m.sha256??'')||!Number.isSafeInteger(m.records)||m.records<0||!Number.isSafeInteger(m.tasks)||m.tasks<0
  ||!Array.isArray(m.exports)||m.exports.length>5000)throw new Error('备份清单无效');
 const seen=new Set<string>();
 for(const a of m.exports){if(!a||typeof a.taskId!=='string'||!/^[a-f0-9-]{36}$/.test(a.taskId)||seen.has(a.taskId)
  ||a.entry!=='exports/'+a.taskId+'.xlsx'||typeof a.name!=='string'||basename(a.name)!==a.name||/[\\/:]/.test(a.name)||!a.name.endsWith('.xlsx')||!/^[a-f0-9]{64}$/.test(a.sha256??''))throw new Error('备份批次文件目录无效');seen.add(a.taskId);}
}
async function boundedEntry(zip:JSZip,name:string,limit:number):Promise<Buffer>{
 const entry=zip.file(name);if(!entry)throw new Error('备份文件不完整');
 return new Promise((accept,reject)=>{
  let size=0,done=false;const chunks:Buffer[]=[];const stream=entry.nodeStream('nodebuffer');
  stream.on('data',(chunk:Buffer)=>{if(done)return;size+=chunk.length;if(size>limit){done=true;stream.pause();reject(new Error('备份解压大小超过限制'));return;}chunks.push(chunk);});
  stream.on('error',()=>{if(!done){done=true;reject(new Error('备份文件解压失败'));}});
  stream.on('end',()=>{if(!done){done=true;accept(Buffer.concat(chunks));}});stream.resume();
 });
}
async function totalSize(path:string):Promise<number>{
 try {const entry=await fs.lstat(path);if(entry.isSymbolicLink())return 0;if(entry.isFile())return entry.size;
  let total=0;for(const child of await fs.readdir(path,{withFileTypes:true})){if(child.isSymbolicLink())continue;total+=await totalSize(join(path,child.name));}return total;
 }catch(e){if(missing(e))return 0;throw e;}
}
async function freeSpace(path:string):Promise<number|null>{
 const available=(fs as typeof fs&{statfs?: (p:string)=>Promise<{bavail:number;bsize:number}>}).statfs;
 if(!available)return null;try{const s=await available(path);return s.bavail*s.bsize;}catch{return null;}
}
async function writeJson(path:string,value:unknown){const temp=path+'.'+randomUUID()+'.tmp';await fs.writeFile(temp,JSON.stringify(value),{flag:'wx',mode:0o600});await fs.rename(temp,path);}

/** Business data only: account credentials and device identity never enter portable archives. */
export class LocalMaintenanceService {
 private readonly root:string;private readonly now:()=>number;private tail:Promise<unknown>=Promise.resolve();private timer?:ReturnType<typeof setInterval>;private firstTimer?:ReturnType<typeof setTimeout>;private stopped=false;private working=0;
 private settings:{automatic:boolean;lastError?:string}={automatic:true};
 constructor(private readonly options:Options){this.root=join(options.userDataPath,'maintenance');this.now=options.now??Date.now;}
 async initialize(){await fs.mkdir(join(this.root,'backups'),{recursive:true,mode:0o700});await plain(this.root);await plain(join(this.root,'backups'));
  try{const s=JSON.parse(await fs.readFile(join(this.root,'settings.json'),'utf8'));this.settings={automatic:s.automatic!==false,...(typeof s.lastError==='string'?{lastError:s.lastError.slice(0,200)}:{})};}catch(e){if(!missing(e))this.settings.lastError='备份设置未能读取，请检查资料目录';}
  // Expired previews are disposable; a confirmed pending restore is always retained.
  try{let pendingId='';try{pendingId=JSON.parse(await fs.readFile(join(this.root,'pending-restore.json'),'utf8')).id;}catch(e){if(!missing(e))throw e;}
   for(const name of await fs.readdir(this.root)){if(!/^restore-[a-f0-9-]{36}$/.test(name)||name==='restore-'+pendingId)continue;
    const folder=join(this.root,name),info=await fs.lstat(folder);if(info.isDirectory()&&!info.isSymbolicLink()&&this.now()-info.mtimeMs>DAY)await removePreview(this.root,folder);}
  }catch{/* A locked or unknown staging directory is left intact for support. */}
 }
 start(){if(this.timer||this.stopped)return;this.firstTimer=setTimeout(()=>{void this.maybeBackup();},60_000);this.firstTimer.unref?.();this.timer=setInterval(()=>{void this.maybeBackup();},60*60_000);this.timer.unref?.();}
 async stop(){this.stopped=true;clearTimeout(this.firstTimer);clearInterval(this.timer);await this.tail.catch(()=>{});}
 isBusy(){return this.working>0;}
 private serial<T>(work:()=>Promise<T>):Promise<T>{const next=this.tail.then(async()=>{this.working++;try{return await work();}finally{this.working--;}});this.tail=next.catch(()=>{});return next;}
 private async entries():Promise<LocalBackupEntry[]>{
  const result:LocalBackupEntry[]=[];for(const name of await fs.readdir(join(this.root,'backups'))){if(!/^[a-f0-9-]{36}\.json$/.test(name))continue;
   try{const m=JSON.parse(await fs.readFile(join(this.root,'backups',name),'utf8'));const db=join(this.root,'backups',m.id+'.sqlite');await plain(db);const s=await fs.stat(db);
    if(m.schema===1&&m.id===name.slice(0,-5)&&Number.isFinite(m.createdAt))result.push({id:m.id,createdAt:m.createdAt,bytes:s.size,version:m.version});
   }catch{/* Keep incomplete backups for investigation, never claim them as usable. */}
  }return result.sort((a,b)=>b.createdAt-a.createdAt);
 }
 async state():Promise<LocalMaintenanceState>{await this.options.authorize();const [databaseBytes,exportBytes,updateBytes,freeBytes,backups]=await Promise.all([
  Promise.all(['','-wal','-shm'].map(s=>totalSize(join(this.options.userDataPath,'data-fusion.sqlite'+s)))).then(s=>s.reduce((a,b)=>a+b,0)),totalSize(this.options.exportDirectory),totalSize(join(this.options.userDataPath,'updates')),freeSpace(this.root),this.entries()]);
  const count=async(table:string,where:string)=>{try{return(await this.options.database.get<{n:number}>(`SELECT count(*) n FROM ${table} WHERE ${where}`))?.n??0;}catch{return 0;}};
  return{...this.settings,backups,databaseBytes,exportBytes,updateBytes,freeBytes,lowSpace:freeBytes!==null&&freeBytes<Math.max(500*1024*1024,databaseBytes*2),
   pendingUploads:(await count('one_window_batches',"upload_status IN ('pending','uploading','failed','paused') AND total>0"))+(await count('return_upload_outbox',"state!='completed'")),
   unresolvedAutomation:(await count('rental_intake_jobs',"phase NOT IN ('accepted','cancelled')"))+(await count('housing_binding_jobs',"phase NOT IN ('completed','cancelled')"))};
 }
 async setAutomatic(enabled:unknown){if(typeof enabled!=='boolean')throw new Error('自动备份设置无效');await this.options.authorize();this.settings.automatic=enabled;await writeJson(join(this.root,'settings.json'),this.settings);return this.state();}
 async maybeBackup(){if(this.stopped||!this.settings.automatic||this.options.busy())return;try{const latest=(await this.entries())[0];if(!latest||this.now()-latest.createdAt>=DAY)await this.backup();}catch{/* The status contains a fixed diagnostic; background backups do not interrupt work. */}}
 async backup():Promise<LocalMaintenanceState>{return this.serial(async()=>{await this.snapshot();return this.state();});}
 private async snapshot():Promise<Manifest>{
  await this.options.authorize();if(this.stopped||this.options.busy())throw new Error('正在处理业务，请等待任务完成后备份');
  if(!this.options.database.backup)throw new Error('当前数据库组件不支持一致性备份');
  const id=randomUUID(),file=join(this.root,'backups',id+'.sqlite');
  try{
   const space=await freeSpace(this.root),size=await totalSize(join(this.options.userDataPath,'data-fusion.sqlite'));
   if(space!==null&&space<size*2+50*1024*1024)throw new Error('可用空间不足，请释放空间后再备份');
   await this.options.database.backup(file);await fs.chmod(file,0o600);const check=await inspectDatabase(file);
   const m:Manifest={schema:1,id,createdAt:this.now(),version:this.options.version,sha256:hash(await fs.readFile(file)),...check,exports:[]};
   await writeJson(join(this.root,'backups',id+'.json'),m);delete this.settings.lastError;await writeJson(join(this.root,'settings.json'),this.settings);
   const entries=await this.entries();for(const old of entries.slice(7)){await fs.unlink(join(this.root,'backups',old.id+'.sqlite'));await fs.unlink(join(this.root,'backups',old.id+'.json'));}return m;
  }catch(e){this.settings.lastError=e instanceof Error&&/^(可用空间不足|正在处理业务)/.test(e.message)?e.message:'本次备份未完成，请检查资料目录和磁盘空间';await writeJson(join(this.root,'settings.json'),this.settings);throw new Error(this.settings.lastError);}
 }
 async exportBackup(id:string,destination:string){return this.serial(async()=>{
  await this.options.authorize();if(!/^[a-f0-9-]{36}$/.test(id)||!isAbsolute(destination))throw new Error('备份文件参数无效');
  await inside(this.root,join(this.root,'backups',id+'.json'));await inside(this.root,join(this.root,'backups',id+'.sqlite'));
  const manifest=JSON.parse(await fs.readFile(join(this.root,'backups',id+'.json'),'utf8')) as Manifest;validManifest(manifest);
  const bytes=await fs.readFile(join(this.root,'backups',id+'.sqlite'));if(hash(bytes)!==manifest.sha256)throw new Error('备份文件校验失败');
  const zip=new JSZip();zip.file('business.sqlite',bytes);let size=bytes.length;if(size>MAX_ARCHIVE)throw new Error('备份超过512MB，请先归档历史批次');const exports:Manifest['exports']=[];
  const db=new NodeSqliteDriver(join(this.root,'backups',id+'.sqlite'));
  try{
   let rows:Array<{task_id:string;file_name:string;file_path:string;sha256:string}>=[];
   try{rows=await db.all('SELECT task_id,file_name,file_path,sha256 FROM one_window_batches WHERE file_path IS NOT NULL AND file_path!=\'\'');}catch{}
   for(const row of rows){if(!/^[a-f0-9-]{36}$/.test(row.task_id))continue;const path=resolve(row.file_path);if(dirname(path)!==resolve(this.options.exportDirectory))continue;
    try{await inside(this.options.exportDirectory,path);const data=await fs.readFile(path);if(hash(data)!==row.sha256)throw new Error('批次文件已修改');size+=data.length;if(size>MAX_ARCHIVE)throw new Error('备份超过512MB，请先归档历史批次');const entry='exports/'+row.task_id+'.xlsx';zip.file(entry,data);exports.push({taskId:row.task_id,entry,name:basename(path),sha256:row.sha256});}
    catch(e){if(missing(e))continue;throw e;}
   }
  }finally{await db.close();}
  const manifestText=JSON.stringify({...manifest,exports});if(size+Buffer.byteLength(manifestText)>MAX_ARCHIVE)throw new Error('备份超过512MB，请先归档历史批次');
  zip.file('manifest.json',manifestText);const output=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',compressionOptions:{level:1}});
  await fs.writeFile(destination,output,{flag:'wx',mode:0o600});return{path:destination};
 });}
 async previewRestore(path:string):Promise<RestorePreview>{return this.serial(async()=>{
  await this.options.authorize();await plain(path);const info=await fs.stat(path);if(info.size>MAX_ARCHIVE)throw new Error('备份文件超过512MB');
  const bytes=await fs.readFile(path);validateZipBudget(bytes);const zip=await JSZip.loadAsync(bytes);let m:Manifest;
  try{m=JSON.parse((await boundedEntry(zip,'manifest.json',2*1024*1024)).toString('utf8'));}catch{throw new Error('备份清单缺失或损坏');}validManifest(m);
  if(newer(m.version,this.options.version))throw new Error('备份版本不兼容，请使用相同或更高版本应用');
  const database=await boundedEntry(zip,'business.sqlite',MAX_ARCHIVE);if(hash(database)!==m.sha256)throw new Error('备份数据校验失败');let expanded=database.length;
  const id=randomUUID(),folder=join(this.root,'restore-'+id);await fs.mkdir(folder,{mode:0o700});try{await fs.writeFile(join(folder,'business.sqlite'),database,{flag:'wx',mode:0o600});const counts=await inspectDatabase(join(folder,'business.sqlite'));
  for(const asset of m.exports){const data=await boundedEntry(zip,asset.entry,MAX_ARCHIVE-expanded);expanded+=data.length;
   if(hash(data)!==asset.sha256)throw new Error('备份批次文件校验失败');await fs.writeFile(join(folder,asset.taskId+'.xlsx'),data,{flag:'wx',mode:0o600});}
  await writeJson(join(folder,'manifest.json'),{...m,stagedAt:this.now()});return{id,createdAt:m.createdAt,version:m.version,...counts,exports:m.exports.length};
  }catch(error){await removePreview(this.root,folder).catch(()=>{});throw error;}
 });}
 async stageRestore(id:string){return this.serial(async()=>{
  await this.options.authorize();if(!/^[a-f0-9-]{36}$/.test(id)||this.options.busy())throw new Error('请等待业务任务完成后恢复');
  const folder=join(this.root,'restore-'+id);await inside(this.root,join(folder,'manifest.json'));const manifest=JSON.parse(await fs.readFile(join(folder,'manifest.json'),'utf8'));validManifest(manifest);
  if(!Number.isFinite((manifest as Manifest&{stagedAt:number}).stagedAt)||this.now()-(manifest as Manifest&{stagedAt:number}).stagedAt>30*60_000)throw new Error('备份预览已过期，请重新选择');
  await this.snapshot();await writeJson(join(this.root,'pending-restore.json'),{schema:1,id,sha256:manifest.sha256});
 });}
 async archive(days:number){return this.serial(async()=>{
  if(!Number.isInteger(days)||days<30||days>3650)throw new Error('请保留至少30天的历史');const backup=await this.snapshot(),cutoff=this.now()-days*DAY;
  const removed=await this.options.database.transaction(async()=>{
   // Keep the latest successful snapshot, any automation journal, and every file delivery journal.
   const outbox=await this.options.database.get("SELECT name FROM sqlite_master WHERE type='table' AND name='return_upload_outbox'");
   const candidates=await this.options.database.all<{id:string}>(`SELECT id FROM runtime_tasks t WHERE t.finished_at<? AND t.status IN ('completed','failed','cancelled')
    AND t.type='data-return' AND NOT EXISTS(SELECT 1 FROM one_window_batches b WHERE b.task_id=t.id)
    ${outbox?'AND NOT EXISTS(SELECT 1 FROM return_upload_outbox o WHERE o.id=t.id)':''}
    AND t.id NOT IN(SELECT complete_task.id FROM runtime_tasks complete_task WHERE complete_task.system_id=t.system_id AND complete_task.matter_id=t.matter_id
     AND complete_task.type='data-return' AND complete_task.status='completed' AND COALESCE(json_extract(complete_task.progress_json,'$.skippedRequests'),0)=0
     ORDER BY complete_task.finished_at DESC,complete_task.created_at DESC,complete_task.rowid DESC LIMIT 1)
    AND (t.status!='completed' OR EXISTS(SELECT 1 FROM runtime_tasks newer WHERE newer.system_id=t.system_id AND newer.matter_id=t.matter_id AND newer.status='completed' AND newer.finished_at>t.finished_at))` ,[cutoff]);
   // Conservative explicit selection: history storage is small enough to retain when a dependency is unknown.
   let n=0;for(const {id} of candidates){await this.options.database.run('DELETE FROM task_output_rows WHERE task_id=?',[id]);n+=(await this.options.database.run('DELETE FROM runtime_tasks WHERE id=?',[id])).changes;}return n;
  });return{removedTasks:removed,backupId:backup.id};
 });}
}
async function inspectDatabase(path:string){const db=new NodeSqliteDriver(path);try{
 if((await db.get<{quick_check:string}>('PRAGMA quick_check'))?.quick_check!=='ok')throw new Error('业务库完整性检查未通过');
 if((await db.all('PRAGMA foreign_key_check')).length)throw new Error('业务库关联完整性检查未通过');
 const records=await db.get<{n:number}>('SELECT count(*) n FROM local_records'),tasks=await db.get<{n:number}>('SELECT count(*) n FROM runtime_tasks');
 return{records:records?.n??0,tasks:tasks?.n??0};
}finally{await db.close();}}
function validateZipBudget(bytes:Buffer){let end=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(bytes.readUInt32LE(i)===0x06054b50){end=i;break;}
 if(end<0)throw new Error('请选择有效的业务备份文件');let cursor=bytes.readUInt32LE(end+16),expanded=0;const count=bytes.readUInt16LE(end+10);if(count>5002)throw new Error('备份文件数量超过限制');
 const names=new Set<string>();for(let i=0;i<count;i++){if(cursor+46>end||bytes.readUInt32LE(cursor)!==0x02014b50)throw new Error('备份压缩结构无效');expanded+=bytes.readUInt32LE(cursor+24);if(expanded>MAX_ARCHIVE)throw new Error('备份解压大小超过限制');const length=bytes.readUInt16LE(cursor+28);const name=bytes.subarray(cursor+46,cursor+46+length).toString('utf8');if(names.has(name)||!['business.sqlite','manifest.json'].includes(name)&&!/^exports\/[a-f0-9-]{36}\.xlsx$/.test(name)&&name!=='exports/')throw new Error('备份包含重复或未知文件');names.add(name);cursor+=46+length+bytes.readUInt16LE(cursor+30)+bytes.readUInt16LE(cursor+32);if(cursor>end)throw new Error('备份压缩结构无效');}
}

/** Called only before the runtime opens SQLite. A pre-restore backup remains available. */
export async function applyPendingLocalRestore(userDataPath:string,exportDirectory:string):Promise<boolean>{
 const root=join(userDataPath,'maintenance'),pending=join(root,'pending-restore.json');let request:{schema:number;id:string;sha256:string};
 try{request=JSON.parse(await fs.readFile(pending,'utf8'));}catch(e){if(missing(e))return false;throw new Error('资料恢复计划损坏，请联系维护人员');}
 if(request.schema!==1||!/^[a-f0-9-]{36}$/.test(request.id))throw new Error('资料恢复计划无效');
 const folder=join(root,'restore-'+request.id);await inside(root,join(folder,'manifest.json'));const m=JSON.parse(await fs.readFile(join(folder,'manifest.json'),'utf8')) as Manifest;validManifest(m);
 const database=join(folder,'business.sqlite');await inside(root,database);if(hash(await fs.readFile(database))!==request.sha256||m.sha256!==request.sha256)throw new Error('待恢复备份校验失败');await inspectDatabase(database);
 const target=join(userDataPath,'data-fusion.sqlite'),previous=join(root,'before-restore-'+request.id+'.sqlite');
 try{
  await plain(target);let protectedCopy=false;
  try{await plain(previous);await inspectDatabase(previous);protectedCopy=true;}catch(e){if(!missing(e)){await fs.rename(previous,previous+'.invalid-'+randomUUID());}}
  if(!protectedCopy){const temp=previous+'.'+randomUUID()+'.tmp',old=new NodeSqliteDriver(target);
   try{await old.backup(temp);await fs.chmod(temp,0o600);await inspectDatabase(temp);await fs.rename(temp,previous);}finally{await old.close();}}
 }catch(e){if(!missing(e))throw e;}
 // Mutate a working copy, keeping the hash-verified source intact if startup is interrupted.
 const staging=target+'.restore-'+request.id+'-'+randomUUID();await fs.copyFile(database,staging,fs.constants.COPYFILE_EXCL);await fs.chmod(staging,0o600);
 const db=new NodeSqliteDriver(staging);try{
  const schedules=await db.all<{matter_id:string;schedule_json:string}>('SELECT matter_id,schedule_json FROM one_window_schedules').catch(()=>[]);
  for(const row of schedules){let s;try{s=JSON.parse(row.schedule_json);}catch{continue;}await db.run('UPDATE one_window_schedules SET schedule_json=?,next_run_at=NULL WHERE matter_id=?',[JSON.stringify({...s,enabled:false,loginAutoRun:false}),row.matter_id]);}
  const autoPlans = await db.get<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='window_auto_return_plans'");
  if (autoPlans) await db.run('UPDATE window_auto_return_plans SET enabled=0,last_batch_id=NULL,last_error=NULL');
  await fs.mkdir(exportDirectory,{recursive:true});await plain(exportDirectory);
  // An absent archived file must never point at a different machine's old path.
  try{await db.run("UPDATE one_window_batches SET file_path='' WHERE file_path IS NOT NULL AND file_path!=''");}catch{}
  for(const asset of m.exports){const source=join(folder,asset.taskId+'.xlsx');await plain(source);if(hash(await fs.readFile(source))!==asset.sha256)throw new Error('恢复批次文件校验失败');
   const path=join(exportDirectory,'恢复-'+request.id.slice(0,8)+'-'+asset.name);try{await fs.copyFile(source,path,fs.constants.COPYFILE_EXCL);}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST'||hash(await fs.readFile(path))!==asset.sha256)throw e;}
   await db.run('UPDATE one_window_batches SET file_path=? WHERE task_id=?',[path,asset.taskId]);}
 }finally{await db.close();}
 // All connections are closed; keep any previous sidecars alongside the recovery backup.
 for(const suffix of ['-wal','-shm']){try{await fs.rename(target+suffix,join(root,'original-sidecar-'+request.id+suffix));}catch(e){if(!missing(e))throw e;}}
 await fs.rename(staging,target);await fs.rename(pending,join(root,'restored-'+request.id+'.json'));return true;
}

/** Snapshot the old schema once per business version, before any initialization migration. */
export async function backupBeforeVersionChange(userDataPath:string,businessVersion:string):Promise<void>{
 if(!version(businessVersion))throw new Error('业务版本无效');
 const source=join(userDataPath,'data-fusion.sqlite');try{await plain(source);}catch(e){if(missing(e))return;throw e;}
 const folder=join(userDataPath,'maintenance','migrations');await fs.mkdir(folder,{recursive:true,mode:0o700});await inside(join(userDataPath,'maintenance'),folder);
 const destination=join(folder,businessVersion+'.sqlite');try{await plain(destination);return;}catch(e){if(!missing(e))throw e;}
 const temporary=destination+'.'+randomUUID()+'.tmp',db=new NodeSqliteDriver(source);
 try{await db.backup(temporary);await fs.chmod(temporary,0o600);await inspectDatabase(temporary);await fs.rename(temporary,destination);}finally{await db.close();}
 const files=(await fs.readdir(folder)).filter(name=>/^\d+\.\d+\.\d+\.sqlite$/.test(name));
 const ordered=await Promise.all(files.map(async name=>({name,at:(await fs.stat(join(folder,name))).mtimeMs})));
 for(const old of ordered.sort((a,b)=>b.at-a.at).slice(3)){await inside(folder,join(folder,old.name));await fs.unlink(join(folder,old.name));}
}
