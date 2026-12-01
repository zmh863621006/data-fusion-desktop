import { backup, DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { backupStatePath } from './operations.mjs';

const safeError = code => Object.assign(new Error(code), { code });
const exists = path => lstat(path).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
async function digest(path) { const hash=createHash('sha256');for await(const bytes of createReadStream(path))hash.update(bytes);return hash.digest('hex'); }
async function regular(path) {const value=await lstat(path);if(!value.isFile()||value.isSymbolicLink())throw safeError('BACKUP_VERIFY_FAILED');return value;}
async function readJson(path) {if((await regular(path)).size>1024*1024)throw safeError('BACKUP_VERIFY_FAILED');return JSON.parse(await readFile(path,'utf8'));}
export async function recordBackupState(path, patch) {
 if(!path)return;let previous={};try{previous=await readJson(path);}catch{}
 await mkdir(dirname(path),{recursive:true,mode:0o700});
 const temp=path+'.'+randomUUID()+'.tmp';
 await writeFile(temp,JSON.stringify({...previous,...patch}),{encoding:'utf8',flag:'wx',mode:0o600});
 try{await rename(temp,path);}finally{await unlink(temp).catch(()=>{});}
}
/** Compatible with the historical one-file command; never overwrites the source or a previous backup. */
export async function createDatabaseBackup(sourcePath,targetPath) {
 const source=resolve(sourcePath),target=resolve(targetPath);
 if(source===target||await exists(target))throw safeError('BACKUP_VERIFY_FAILED');
 if(!await exists(source))throw safeError('BACKUP_SOURCE_MISSING');await regular(source);
 await mkdir(dirname(target),{recursive:true,mode:0o700});if((await lstat(dirname(target))).isSymbolicLink())throw safeError('BACKUP_VERIFY_FAILED');
 const temp=target+'.'+randomUUID()+'.partial',db=new DatabaseSync(source,{readOnly:true});
 try{
  await backup(db,temp);await chmod(temp,0o600);
  const check=new DatabaseSync(temp,{readOnly:true});try{if(check.prepare('PRAGMA quick_check').get().quick_check!=='ok'||check.prepare('PRAGMA foreign_key_check').all().length)throw safeError('BACKUP_VERIFY_FAILED');}finally{check.close();}
  await link(temp,target);return{bytes:(await regular(target)).size,sha256:await digest(target)};
 }finally{db.close();await unlink(temp).catch(()=>{});}
}
async function verifyCopy(databasePath,scratchParent) {
 const scratch=await mkdtemp(join(scratchParent??tmpdir(),'df-backup-verify-'));
 try{
  const copy=join(scratch,'restored.sqlite');await copyFile(databasePath,copy);await chmod(copy,0o600);
  const db=new DatabaseSync(copy,{readOnly:true});try{
   if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)throw safeError('BACKUP_VERIFY_FAILED');
   return{integrity:'ok',tables:db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n};
  }finally{db.close();}
 }finally{if(dirname(resolve(scratch))!==resolve(scratchParent??tmpdir()))throw safeError('BACKUP_VERIFY_FAILED');await rm(scratch,{recursive:true,force:true});}
}
/** Verifies a disposable restoration, never opens or replaces the running production database. */
export async function verifyBackup(path,{scratchParent}={}) {
 const info=await lstat(path);if(info.isSymbolicLink())throw safeError('BACKUP_VERIFY_FAILED');
 if(info.isFile())return verifyCopy(path,scratchParent);
 if(!info.isDirectory())throw safeError('BACKUP_VERIFY_FAILED');
 const root=resolve(path),manifest=await readJson(join(root,'manifest.json'));
 if(manifest.schema!==1||manifest.status!=='complete'||!Array.isArray(manifest.files)||manifest.files.length>100000)throw safeError('BACKUP_VERIFY_FAILED');
 for(const file of manifest.files){
  if(typeof file.path!=='string'||file.path.includes('\\')||file.path.split('/').includes('..')||file.path.startsWith('/')||file.path.includes(':'))throw safeError('BACKUP_VERIFY_FAILED');
  const target=resolve(root,file.path);if(!target.startsWith(root+sep))throw safeError('BACKUP_VERIFY_FAILED');
  let ancestor=dirname(target);while(ancestor!==root){if((await lstat(ancestor)).isSymbolicLink())throw safeError('BACKUP_VERIFY_FAILED');ancestor=dirname(ancestor);}
  if((await regular(target)).size!==file.bytes||await digest(target)!==file.sha256)throw safeError('BACKUP_VERIFY_FAILED');
 }
 if(!manifest.files.some(file=>file.path==='admin.sqlite'))throw safeError('BACKUP_VERIFY_FAILED');
 return{...await verifyCopy(join(root,'admin.sqlite'),scratchParent),files:manifest.files.length,configurationFiles:manifest.files.filter(f=>f.path.startsWith('configuration/')).length};
}
async function pruneBackups(directory,retentionDays,maxCopies,now) {
 const complete=[];
 for(const item of await readdir(directory,{withFileTypes:true})){
  if(!item.isDirectory()||item.isSymbolicLink()||!/^admin-backup-\d{13}-[a-f0-9-]{36}$/.test(item.name))continue;
  try{const manifest=await readJson(join(directory,item.name,'manifest.json'));if(manifest.schema===1&&manifest.status==='complete'&&Number.isSafeInteger(manifest.createdAt)&&Number.isSafeInteger(manifest.verifiedAt))complete.push({name:item.name,createdAt:manifest.createdAt});}catch{}
 }
 complete.sort((a,b)=>b.createdAt-a.createdAt);let removed=0;
 for(const [index,item]of complete.entries())if(index>0&&(index>=maxCopies||now-item.createdAt>retentionDays*86400000)){
  const target=resolve(directory,item.name);if(dirname(target)!==resolve(directory)||(await lstat(target)).isSymbolicLink())throw safeError('BACKUP_VERIFY_FAILED');await rm(target,{recursive:true});removed++;
 }
 return removed;
}
export async function runScheduledBackup({source,directory,configFiles=[],artifactDirectories={},statusPath=backupStatePath(resolve(source)),retentionDays=14,maxCopies=14,now=Date.now(),scratchParent}={}) {
 if(!source||!directory)throw safeError('BACKUP_SOURCE_MISSING');
 const base=resolve(directory),sourcePath=resolve(source);
 if(base===parse(base).root||base===dirname(sourcePath)||!Number.isInteger(retentionDays)||retentionDays<1||retentionDays>3650||!Number.isInteger(maxCopies)||maxCopies<1||maxCopies>1000)throw safeError('BACKUP_VERIFY_FAILED');
 await mkdir(base,{recursive:true,mode:0o700});if((await lstat(base)).isSymbolicLink())throw safeError('BACKUP_VERIFY_FAILED');
 const lock=join(base,'.backup.lock');let locked=false,bundle;
 try{
  if(await exists(lock)){const info=await lstat(lock);if(!info.isSymbolicLink()&&now-info.mtimeMs>12*3600000)await unlink(lock);}
  try{await writeFile(lock,JSON.stringify({startedAt:now}),{flag:'wx',mode:0o600});locked=true;}catch{throw safeError('BACKUP_BUSY');}
  await recordBackupState(statusPath,{status:'running',lastAttemptAt:now,code:null});
  for (const file of configFiles) if(file.required && (!file.path || !await exists(file.path))) throw safeError('BACKUP_CONFIG_MISSING');
  bundle=join(base,'admin-backup-'+now+'-'+randomUUID());await mkdir(bundle,{mode:0o700});
  const files=[];
  await createDatabaseBackup(sourcePath,join(bundle,'admin.sqlite'));
  async function addFile(path,relative){
   await regular(path);const dest=join(bundle,relative);await mkdir(dirname(dest),{recursive:true,mode:0o700});await copyFile(path,dest);await chmod(dest,0o600);
  }
  for(const [index,file]of configFiles.entries()){
   if(!file.path||!await exists(file.path)){if(file.required)throw safeError('BACKUP_CONFIG_MISSING');continue;}
   await addFile(file.path,'configuration/'+String(index).padStart(2,'0')+'-'+basename(file.path).replace(/[^A-Za-z0-9._-]/g,'_'));
  }
  const snapshot=new DatabaseSync(join(bundle,'admin.sqlite'),{readOnly:true});
  try{
   const tables=new Set(snapshot.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name));
   const groups=[['releases','update_artifacts',()=>snapshot.prepare("SELECT a.storage_name,u.sha256,a.bytes FROM update_artifacts a JOIN updates u ON u.id=a.update_id WHERE a.state='ready'").all()],
    ['business-releases','business_releases',()=>snapshot.prepare("SELECT storage_name,sha256,bytes FROM business_releases WHERE state='ready'").all()],
    ['business-internal-releases','business_internal_releases',()=>snapshot.prepare("SELECT storage_name,sha256,bytes FROM business_internal_releases WHERE state='ready'").all()]];
   for(const [group,table,rows]of groups)if(tables.has(table))for(const row of rows()){
    if(typeof row.storage_name!=='string'||basename(row.storage_name)!==row.storage_name||!artifactDirectories[group])throw safeError('BACKUP_CONFIG_MISSING');
    const from=join(artifactDirectories[group],row.storage_name),relative='artifacts/'+group+'/'+row.storage_name;await addFile(from,relative);
    const to=join(bundle,relative);if((await regular(to)).size!==row.bytes||await digest(to)!==row.sha256)throw safeError('BACKUP_VERIFY_FAILED');
   }
  }finally{snapshot.close();}
  async function collect(dir,relative=''){
   for(const entry of await readdir(dir,{withFileTypes:true})){
    const path=join(dir,entry.name),part=(relative?relative+'/':'')+entry.name;
    if(entry.isSymbolicLink())throw safeError('BACKUP_VERIFY_FAILED');
    if(entry.isDirectory())await collect(path,part);else if(entry.isFile())files.push({path:part,bytes:(await regular(path)).size,sha256:await digest(path)});
   }
  }
  await collect(bundle);await writeFile(join(bundle,'manifest.json'),JSON.stringify({schema:1,status:'complete',createdAt:now,files},null,2),{flag:'wx',mode:0o600});
  const verified=await verifyBackup(bundle,{scratchParent});
  await writeFile(join(bundle,'manifest.json'),JSON.stringify({schema:1,status:'complete',createdAt:now,verifiedAt:Date.now(),files},null,2),{mode:0o600});
  const pruned=await pruneBackups(base,retentionDays,maxCopies,now);
  await recordBackupState(statusPath,{status:'ok',lastAttemptAt:now,lastSuccessAt:now,code:null,scope:'database-config-artifacts',files:verified.files,verifiedAt:Date.now()});
  return{status:'ok',bundle,files:files.length,verified:true,pruned};
 }catch(error){
  const code=['BACKUP_FAILED','BACKUP_BUSY','BACKUP_SOURCE_MISSING','BACKUP_VERIFY_FAILED','BACKUP_CONFIG_MISSING'].includes(error.code)?error.code:'BACKUP_FAILED';
  // Remove only this attempt's incomplete copy. Never remove a verified bundle or any previous backup on failure.
  if(bundle && dirname(resolve(bundle))===base && /^admin-backup-\d{13}-[a-f0-9-]{36}$/.test(basename(bundle))) {
    let verified=false;try{verified=Number.isSafeInteger((await readJson(join(bundle,'manifest.json'))).verifiedAt);}catch{}
    if(!verified && !(await lstat(bundle)).isSymbolicLink()) await rm(bundle,{recursive:true,force:true}).catch(()=>{});
  }
  await recordBackupState(statusPath,{status:'error',lastAttemptAt:now,code}).catch(()=>{});throw safeError(code);
 }finally{if(locked)await unlink(lock).catch(()=>{});}
}
