import { afterEach, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile, mkdir, rm, utimes } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import JSZip from 'jszip';
import { NodeSqliteDriver } from '../core/storage/database';
import { SqliteLocalRepository } from '../core/storage/sqlite-repository';
import { SqlitePlatformStore } from '../core/storage/platform-store';
import { applyPendingLocalRestore, backupBeforeVersionChange, LocalMaintenanceService } from './local-maintenance';

const roots:string[]=[],open=new Set<NodeSqliteDriver>();
const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
afterEach(async()=>{
  for(const db of open){await db.close();}open.clear();
  for(const root of roots.splice(0)){
    if(dirname(resolve(root))!==resolve(tmpdir())||!root.startsWith(join(tmpdir(),'fusion-maintenance-')))throw new Error('Unsafe fixture cleanup');
    await rm(root,{recursive:true,force:true});
  }
});
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'fusion-maintenance-'));roots.push(root);
  const exports=join(root,'exports');await mkdir(exports);
  const db=new NodeSqliteDriver(join(root,'data-fusion.sqlite'));open.add(db);
  await new SqliteLocalRepository(db).initialize();const store=new SqlitePlatformStore(db);await store.initialize();
  await db.exec(`CREATE TABLE one_window_batches(task_id TEXT PRIMARY KEY,file_name TEXT,file_path TEXT,sha256 TEXT,total INTEGER,upload_status TEXT);
    CREATE TABLE one_window_schedules(matter_id TEXT PRIMARY KEY,schedule_json TEXT,next_run_at INTEGER);
    CREATE TABLE rental_intake_jobs(id TEXT,phase TEXT);CREATE TABLE housing_binding_jobs(id TEXT,phase TEXT);`);
  await db.run("INSERT INTO local_records(system_id,matter_id,record_key,data_json,first_seen_at,updated_at) VALUES('source','matter','r1','{\"name\":\"人工修改\"}',1,1)");
  let now=Date.parse('2026-12-01T00:00:00Z'),busy=false,allowed=true;
  const service=new LocalMaintenanceService({userDataPath:root,exportDirectory:exports,version:'1.1.22',database:db,now:()=>now,busy:()=>busy,authorize:async()=>{if(!allowed)throw new Error('未授权');}});
  await service.initialize();
  return{root,exports,db,store,service,clock:(value:number)=>{now=value;},busy:(value:boolean)=>{busy=value;},allowed:(value:boolean)=>{allowed=value;},close:async()=>{open.delete(db);await db.close();}};
}
async function zipEdit(path:string,change:(zip:JSZip)=>Promise<void>|void){const zip=await JSZip.loadAsync(await readFile(path));await change(zip);await writeFile(path,await zip.generateAsync({type:'nodebuffer'}));}

describe('local business maintenance in an isolated profile',()=>{
  it('takes a WAL-consistent snapshot, keeps seven snapshots, and checks authorization/busy state',async()=>{
    const f=await fixture();f.busy(true);await expect(f.service.backup()).rejects.toThrow('正在处理业务');
    f.busy(false);for(let i=0;i<8;i++){f.clock(Date.parse('2026-12-01T00:00:00Z')+i*86400000);await f.service.backup();}
    const state=await f.service.state();expect(state.backups).toHaveLength(7);expect(state.databaseBytes).toBeGreaterThan(0);
    const copy=new NodeSqliteDriver(join(f.root,'maintenance','backups',state.backups[0].id+'.sqlite'));open.add(copy);
    expect(await copy.get('SELECT data_json FROM local_records')).toEqual({data_json:'{"name":"人工修改"}'});
    f.allowed(false);await expect(f.service.state()).rejects.toThrow('未授权');
  });

  it('exports and restores original workbook bytes while retaining local identity and disabling schedules',async()=>{
    const f=await fixture(),id=randomUUID(),file=join(f.exports,'原始批次.xlsx'),payload=Buffer.from('original workbook bytes');
    await writeFile(file,payload);await writeFile(join(f.root,'license.json'),'local-identity');
    await f.db.run('INSERT INTO one_window_batches VALUES(?,?,?,?,?,?)',[id,'原始批次.xlsx',file,sha(payload),2,'failed']);
    await f.db.run('INSERT INTO one_window_batches VALUES(?,?,?,?,?,?)',[randomUUID(),'lost.xlsx',join(f.exports,'lost.xlsx'),'a'.repeat(64),1,'failed']);
    await f.db.run('INSERT INTO one_window_schedules VALUES(?,?,?)',['matter',JSON.stringify({enabled:true,loginAutoRun:true}),123]);
    await f.db.exec("CREATE TABLE window_auto_return_plans(system_id TEXT PRIMARY KEY,enabled INTEGER,last_batch_id TEXT,last_error TEXT); INSERT INTO window_auto_return_plans VALUES('guangdong-hrss',1,'old-batch','old-error');");
    const snapshot=(await f.service.backup()).backups[0],archive=join(f.root,'transfer.dfbackup');await f.service.exportBackup(snapshot.id,archive);
    const preview=await f.service.previewRestore(archive);expect(preview).toMatchObject({records:1,exports:1,version:'1.1.22'});
    await f.db.run("UPDATE local_records SET data_json='{}'");await f.service.stageRestore(preview.id);await f.close();
    const staged=join(f.root,'maintenance','restore-'+preview.id,'business.sqlite'),before=sha(await readFile(staged));
    expect(await applyPendingLocalRestore(f.root,f.exports)).toBe(true);expect(sha(await readFile(staged))).toBe(before);
    const db=new NodeSqliteDriver(join(f.root,'data-fusion.sqlite'));open.add(db);
    expect(await db.get('SELECT data_json FROM local_records')).toEqual({data_json:'{"name":"人工修改"}'});
    const rows=await db.all<{file_path:string}>('SELECT file_path FROM one_window_batches');expect(rows.filter(r=>!r.file_path)).toHaveLength(1);
    const restored=rows.find(r=>r.file_path)!.file_path;expect(await readFile(restored)).toEqual(payload);expect(restored).toContain('恢复-');
    const schedule=await db.get<{schedule_json:string;next_run_at:null}>('SELECT * FROM one_window_schedules');
    expect(JSON.parse(schedule!.schedule_json)).toMatchObject({enabled:false,loginAutoRun:false});expect(schedule!.next_run_at).toBeNull();
    expect(await db.get('SELECT enabled,last_batch_id,last_error FROM window_auto_return_plans')).toEqual({enabled:0,last_batch_id:null,last_error:null});
    expect(await readFile(join(f.root,'license.json'),'utf8')).toBe('local-identity');expect(await applyPendingLocalRestore(f.root,f.exports)).toBe(false);
    const old=new NodeSqliteDriver(join(f.root,'maintenance','before-restore-'+preview.id+'.sqlite'));open.add(old);
    expect(await old.get('SELECT data_json FROM local_records')).toEqual({data_json:'{}'});
  });

  it('rejects tampered data, newer versions, unknown zip entries, and missing manifests',async()=>{
    const f=await fixture(),id=(await f.service.backup()).backups[0].id;
    const make=async(name:string)=>{const path=join(f.root,name+'.dfbackup');await f.service.exportBackup(id,path);return path;};
    const tampered=await make('tampered');await zipEdit(tampered,zip=>{zip.file('business.sqlite',Buffer.from('bad'));});await expect(f.service.previewRestore(tampered)).rejects.toThrow('校验失败');
    const newer=await make('newer');await zipEdit(newer,async zip=>{const m=JSON.parse(await zip.file('manifest.json')!.async('string'));m.version='2.0.0';zip.file('manifest.json',JSON.stringify(m));});await expect(f.service.previewRestore(newer)).rejects.toThrow('版本不兼容');
    const unknown=await make('unknown');await zipEdit(unknown,zip=>{zip.file('credentials.json','secret');});await expect(f.service.previewRestore(unknown)).rejects.toThrow('未知文件');
    const missing=await make('missing');await zipEdit(missing,zip=>{zip.remove('manifest.json');});await expect(f.service.previewRestore(missing)).rejects.toThrow('清单');
  });

  it('refuses tampered staged data and expired/busy restore without changing the current database',async()=>{
    const f=await fixture(),id=(await f.service.backup()).backups[0].id,path=join(f.root,'valid.dfbackup');await f.service.exportBackup(id,path);
    const preview=await f.service.previewRestore(path);f.busy(true);await expect(f.service.stageRestore(preview.id)).rejects.toThrow('等待');f.busy(false);
    f.clock(Date.parse('2026-12-01T01:00:00Z'));await expect(f.service.stageRestore(preview.id)).rejects.toThrow('过期');
    const second=await f.service.previewRestore(path);await f.service.stageRestore(second.id);await f.close();
    await writeFile(join(f.root,'maintenance','restore-'+second.id,'business.sqlite'),'tampered');
    await expect(applyPendingLocalRestore(f.root,f.exports)).rejects.toThrow('校验失败');
    const db=new NodeSqliteDriver(join(f.root,'data-fusion.sqlite'));open.add(db);expect((await db.get<{n:number}>('SELECT count(*) n FROM local_records'))?.n).toBe(1);
  });

  it('archives old readonly snapshots while retaining latest success, automation, uploads, ledger and edits',async()=>{
    const f=await fixture(),old=Date.parse('2026-01-01T00:00:00Z');
    for(const [id,type,status,at] of [['old','data-return','completed',old],['latest','data-return','completed',old+1],['write','rental-intake','completed',old],['upload','data-return','completed',old],['failed','data-return','failed',old],['paused','data-return','paused',old]] as const){
      await f.store.save({id,name:id,type,systemId:'source',matterId:'matter',status,createdAt:at,finishedAt:at,progress:{current:1}});
      await f.store.replaceTaskOutput(id,'source','matter',[{recordKey:id,data:{id}}]);
    }
    await f.db.run('INSERT INTO one_window_batches VALUES(?,?,?,?,?,?)',['upload','file.xlsx','',sha('x'),1,'failed']);
    const result=await f.service.archive(90);expect(result.removedTasks).toBe(2);
    expect((await f.db.all<{id:string}>('SELECT id FROM runtime_tasks ORDER BY id')).map(r=>r.id)).toEqual(['latest','paused','upload','write']);
    expect(await f.db.get('SELECT data_json FROM local_records')).toEqual({data_json:'{"name":"人工修改"}'});
    expect(result.backupId).toBeTruthy();
  });

  it('makes a pre-migration snapshot once per version without opening a nonexistent database',async()=>{
    const f=await fixture();await f.close();await backupBeforeVersionChange(f.root,'1.1.22');
    const before=await readFile(join(f.root,'maintenance','migrations','1.1.22.sqlite'));
    const db=new NodeSqliteDriver(join(f.root,'data-fusion.sqlite'));open.add(db);await db.run("DELETE FROM local_records");open.delete(db);await db.close();
    await backupBeforeVersionChange(f.root,'1.1.22');expect(await readFile(join(f.root,'maintenance','migrations','1.1.22.sqlite'))).toEqual(before);
    const empty=join(f.root,'new-profile');await mkdir(empty);await backupBeforeVersionChange(empty,'1.1.22');expect(await readdir(empty)).toEqual([]);
  });

  it('retains the latest complete dashboard snapshot and every durable upload journal task',async()=>{
    const f=await fixture(),old=Date.parse('2026-01-01T00:00:00Z');
    await f.db.exec('CREATE TABLE return_upload_outbox(id TEXT PRIMARY KEY,state TEXT);');
    for(const [id,skipped,at] of [['full',0,old],['partial',1,old+1],['blocked',0,old-1]] as const){
      await f.store.save({id,name:id,type:'data-return',systemId:'source',matterId:'matter',status:'completed',createdAt:at,finishedAt:at,progress:{current:1,skippedRequests:skipped}});
      await f.store.replaceTaskOutput(id,'source','matter',[{recordKey:id,data:{id}}]);
    }
    await f.db.run("INSERT INTO return_upload_outbox VALUES('blocked','blocked')");
    expect((await f.service.state()).pendingUploads).toBe(1);expect((await f.service.archive(90)).removedTasks).toBe(0);
    expect((await f.store.successfulSnapshots('source',['matter'])).records[0].data).toEqual({id:'full'});
  });

  it('only removes expired disposable previews, retaining a pending restore and current previews',async()=>{
    const f=await fixture(),expired='restore-'+randomUUID(),pendingId=randomUUID(),current='restore-'+randomUUID();
    for(const name of [expired,'restore-'+pendingId,current])await mkdir(join(f.root,'maintenance',name));
    const old=new Date('2026-01-01T00:00:00Z');for(const name of [expired,'restore-'+pendingId])await utimes(join(f.root,'maintenance',name),old,old);
    await writeFile(join(f.root,'maintenance','pending-restore.json'),JSON.stringify({id:pendingId}));await f.service.initialize();
    const files=await readdir(join(f.root,'maintenance'));expect(files).not.toContain(expired);expect(files).toContain(current);expect(files).toContain('restore-'+pendingId);
  });
});
