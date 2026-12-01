import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdtemp,readFile,writeFile,mkdir,rm,readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDatabaseBackup,runScheduledBackup,verifyBackup } from '../backup-service.mjs';
async function fixture(t){const root=await mkdtemp(join(tmpdir(),'df-backup-test-'));const source=join(root,'live.sqlite'),db=new DatabaseSync(source);db.exec('PRAGMA journal_mode=WAL;CREATE TABLE example(id INTEGER PRIMARY KEY,value TEXT);INSERT INTO example VALUES(1,\'snapshot\')');t.after(async()=>{db.close();await rm(root,{recursive:true,force:true});});return{root,source,db};}
test('one-file backup includes committed WAL data and independently verifies without overwriting live data or backups',async t=>{
 const f=await fixture(t),target=join(f.root,'snapshot.sqlite');await createDatabaseBackup(f.source,target);
 f.db.exec("INSERT INTO example VALUES(2,'later')");
 const snapshot=new DatabaseSync(target,{readOnly:true});assert.equal(snapshot.prepare('SELECT count(*) n FROM example').get().n,1);snapshot.close();
 assert.equal((await verifyBackup(target)).integrity,'ok');assert.equal(f.db.prepare('SELECT count(*) n FROM example').get().n,2);
 await assert.rejects(createDatabaseBackup(f.source,target));await assert.rejects(createDatabaseBackup(f.source,f.source));
});
test('scheduled backup includes required protected configuration and ready artifacts; tampering fails isolated verification',async t=>{
 const f=await fixture(t),artifacts=join(f.root,'business-releases');await mkdir(artifacts);
 const bytes=Buffer.from('synthetic immutable asar'),sha=createHash('sha256').update(bytes).digest('hex');await writeFile(join(artifacts,'test.asar'),bytes);
 f.db.exec('CREATE TABLE business_releases(storage_name TEXT,state TEXT,sha256 TEXT,bytes INTEGER)');f.db.prepare("INSERT INTO business_releases VALUES(?,'ready',?,?)").run('test.asar',sha,bytes.length);
 const key=join(f.root,'synthetic-private.pem');await writeFile(key,'SYNTHETIC_PRIVATE_CONFIG');
 const statusPath=join(f.root,'status.json'),result=await runScheduledBackup({source:f.source,directory:join(f.root,'backups'),configFiles:[{path:key,required:true}],artifactDirectories:{'business-releases':artifacts},statusPath});
 assert.equal(result.verified,true);const manifest=JSON.parse(await readFile(join(result.bundle,'manifest.json'),'utf8'));assert(manifest.verifiedAt);assert(manifest.files.some(f=>f.path==='artifacts/business-releases/test.asar'));
 assert.equal((await verifyBackup(result.bundle)).configurationFiles,1);assert.equal(JSON.parse(await readFile(statusPath,'utf8')).scope,'database-config-artifacts');
 await writeFile(join(result.bundle,'artifacts/business-releases/test.asar'),'changed');await assert.rejects(verifyBackup(result.bundle),{code:'BACKUP_VERIFY_FAILED'});
 assert.equal(f.db.prepare('SELECT value FROM example').get().value,'snapshot');
});
test('retention prunes only complete verified owned bundles and a failed attempt preserves the last good backup status',async t=>{
 const f=await fixture(t),directory=join(f.root,'backups'),statusPath=join(f.root,'status.json'),firstTime=Date.now()-86400000;
 const first=await runScheduledBackup({source:f.source,directory,statusPath,now:firstTime,maxCopies:1});
 await mkdir(join(directory,'customer-files'));await writeFile(join(directory,'customer-files','keep.txt'),'keep');
 const second=await runScheduledBackup({source:f.source,directory,statusPath,now:Date.now(),maxCopies:1});assert.equal(second.pruned,1);
 assert(!(await readdir(directory)).includes(first.bundle.split(/[\\/]/).pop()));assert.equal(await readFile(join(directory,'customer-files','keep.txt'),'utf8'),'keep');
 const success=JSON.parse(await readFile(statusPath,'utf8')).lastSuccessAt;
 await assert.rejects(runScheduledBackup({source:f.source,directory,statusPath,configFiles:[{path:join(f.root,'missing.key'),required:true}]}),{code:'BACKUP_CONFIG_MISSING'});
 const status=JSON.parse(await readFile(statusPath,'utf8'));assert.equal(status.status,'error');assert.equal(status.lastSuccessAt,success);assert.equal(status.code,'BACKUP_CONFIG_MISSING');assert.equal((await verifyBackup(second.bundle)).integrity,'ok');
});
