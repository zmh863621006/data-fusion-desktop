import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createAdminServer } from '../app.mjs';
import { password, captchaFactory, loginCaptcha } from './helpers.mjs';
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});
async function fixture(t,options={}){
 const directory=await mkdtemp(join(tmpdir(),'df-operations-')),dataPath=join(directory,'admin.sqlite');
 const server=createAdminServer({dataPath,privateKey,initialPassword:password,captchaFactory,...options});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await rm(directory,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${server.address().port}`;let cookie='';
 async function api(path,body,method=body===undefined?'GET':'POST',auth=cookie){const response=await fetch(base+path,{method,headers:{cookie:auth,'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return{status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};}
 async function login(username){const value=await loginCaptcha(base,{username,password});const result=await api('/api/admin/login',value.body,'POST',value.token);assert.equal(result.status,200);return result.cookie;}
 cookie=await login('admin');
 const mutate=work=>{const db=new DatabaseSync(dataPath);try{return work(db);}finally{db.close();}};
 return{directory,dataPath,api,login,mutate};
}
test('device heartbeat stores bounded operational fields, preserves old reports and cannot change notes',async t=>{
 const f=await fixture(t),customer=(await f.api('/api/admin/customers',{name:'合成版本测试'})).body;
 const license=(await f.api('/api/admin/licenses',{customerId:customer.id,mode:'online',expiresAt:Date.now()+86400000,maxDevices:1,allowedSystems:['market-access'],allowedMatters:{'market-access':['business-application-query']}})).body;
 const deviceId='3'.repeat(64),meta={businessVersion:'1.1.22',shellVersion:'1.1.21',platform:'linux',arch:'arm64',updateState:'error',updateErrorCode:'UPDATE_DOWNLOAD_FAILED',note:'不得写入',token:'SYNTHETIC_TOKEN'};
 const activated=await f.api('/api/activate',{key:license.activationCode,deviceId,clientInfo:meta});assert.equal(activated.status,200);
 let row=(await f.api('/api/admin/devices?business_version=1.1.22&platform=linux&arch=arm64&online_state=online')).body.rows[0];
 assert(row);assert.equal(row.shell_version,'1.1.21');assert.equal(row.update_error_code,'UPDATE_DOWNLOAD_FAILED');assert.equal(row.note,'');assert.equal(row.authorization_state,'valid');
 assert(!JSON.stringify(row).includes('SYNTHETIC_TOKEN'));
 assert.equal((await f.api(`/api/admin/devices/${row.id}`,{note:'粤海1号窗口'},'PATCH')).status,200);
 const body={licenseId:license.id,deviceId,proof:activated.body};
 assert.equal((await f.api('/api/license/status',body)).status,200);
 row=(await f.api('/api/admin/devices?note=粤海')).body.rows[0];assert.equal(row.business_version,'1.1.22');assert.equal(row.note,'粤海1号窗口');
 assert.equal((await f.api('/api/license/status',{...body,clientInfo:{businessVersion:'https://secret.invalid/',updateState:'error',updateErrorCode:'password=SYNTHETIC'}})).status,200);
 row=(await f.api('/api/admin/devices?update_error_code=UNKNOWN_ERROR')).body.rows[0];assert.equal(row.business_version,'1.1.22');
 await f.api('/api/license/status',{...body,clientInfo:{updateState:'up-to-date'}});
 row=(await f.api('/api/admin/devices')).body.rows[0];assert.equal(row.update_error_code,'');
 assert.equal((await f.api(`/api/admin/devices/${row.id}`,{note:'x',businessVersion:'8.0.0'},'PATCH')).status,400);
 assert.equal((await f.api(`/api/admin/devices/${row.id}`,{note:'x\ninvalid'},'PATCH')).status,400);
 const viewer=(await f.api('/api/admin/users',{username:'ops-viewer',password,role:'viewer'})).body;assert(viewer.id);
 const viewerCookie=await f.login('ops-viewer');
 assert.equal((await f.api(`/api/admin/devices/${row.id}`,{note:'forbidden'},'PATCH',viewerCookie)).status,403);
});
test('device counts distinguish bindings, valid grants, recent heartbeats, expired and offline clients',async t=>{
 const f=await fixture(t),now=Date.now();
 f.mutate(db=>{
  for(const [i,mode,expiry,customerEnabled,status,seen]of [
   [0,'online',now+86400000,1,'active',now],[1,'online',now-1,1,'active',now],
   [2,'online',now+86400000,0,'active',now],[3,'offline',now+86400000,1,'active',0],
   [4,'online',now+86400000,1,'revoked',now],[5,'online',now+86400000,1,'active',now-3600000]]){
   db.prepare('INSERT INTO customers(id,name,enabled,created_at) VALUES(?,?,?,?)').run('c'+i,'客户'+i,customerEnabled,now);
   db.prepare('INSERT INTO licenses(id,customer_id,mode,expires_at,allowed_systems_json,created_at) VALUES(?,?,?,?,?,?)').run('l'+i,'c'+i,mode,expiry,'[]',now);
   db.prepare('INSERT INTO devices(id,license_id,device_id,status,activated_at,last_seen_at) VALUES(?,?,?,?,?,?)').run('d'+i,'l'+i,String(i).repeat(64),status,now,seen);
  }
 });
 const summary=(await f.api('/api/admin/bootstrap?compact=1')).body.summary;
 assert.equal(summary.boundDevices,5);assert.equal(summary.activeDevices,3);assert.equal(summary.onlineDevices,1);assert.equal(summary.revokedDevices,1);assert.equal(summary.offlineUnknownDevices,1);
 assert.equal((await f.api('/api/admin/devices?authorization_state=invalid')).body.total,3);
 const unknown=(await f.api('/api/admin/devices?online_state=unknown')).body.rows;assert.equal(unknown.length,1);assert.equal(unknown[0].license_mode,'offline');
 const all=(await f.api('/api/admin/bootstrap')).body.devices;assert.equal(all.find(d=>d.id==='d3').online_state,'unknown');assert.equal(all.find(d=>d.id==='d5').online_state,'offline');
});
test('operations health requires management login, keeps liveness compatible and never exposes backup secrets or paths',async t=>{
 const f=await fixture(t,{operationsDisk:async()=>({bavail:1000,bsize:4096,blocks:1000000})});
 assert.deepEqual((await f.api('/api/health',undefined,'GET','')).body,{status:'ok'});
 assert.equal((await f.api('/api/admin/operations',undefined,'GET','')).status,401);
 await mkdir(join(f.directory,'operations'));await writeFile(join(f.directory,'operations','backup-status.json'),JSON.stringify({status:'error',lastSuccessAt:Date.now()-86400000,lastAttemptAt:Date.now(),code:'BACKUP_FAILED',path:'SYNTHETIC_PRIVATE_PATH',secret:'SYNTHETIC_SECRET'}));
 const result=await f.api('/api/admin/operations');assert.equal(result.status,200);assert.equal(result.body.database.status,'ok');assert.equal(result.body.disk.status,'low');assert.equal(result.body.backup.code,'BACKUP_FAILED');assert.equal(result.body.backup.stale,false);assert.equal(result.body.oss.verified,false);
 assert(!JSON.stringify(result.body).includes('SYNTHETIC'));assert(!JSON.stringify(result.body).includes(f.directory));
});
