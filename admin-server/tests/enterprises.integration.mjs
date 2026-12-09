import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createAdminServer } from '../app.mjs';
import { validCreditCode, aliyunProvider, createEnterpriseStore } from '../enterprises.mjs';
import catalog from '../../src/plugins/government-info/matter-catalog.json' with { type: 'json' };
import { password, captchaFactory, loginCaptcha } from './helpers.mjs';

const alphabet = '0123456789ABCDEFGHJKLMNPQRTUWXY';
function credit(prefix) { return prefix + alphabet[(31 - [1,3,9,27,19,26,16,17,20,29,25,13,8,24,10,30,28].reduce((s,w,i) => s + alphabet.indexOf(prefix[i])*w, 0)%31)%31]; }
const code = credit('91440300123456789'), otherCode = credit('91440300987654321');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
async function fixture(t, provider) {
  const server = createAdminServer({ dataPath: ':memory:', privateKey, initialPassword: password, enterpriseProvider: provider, captchaFactory });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  let cookie = '';
  async function api(path, body, method = body === undefined ? 'GET' : 'POST', token = cookie) {
    if (path === '/api/admin/login') { const input=await loginCaptcha(`http://127.0.0.1:${server.address().port}`,body,token); body=input.body; token=input.token; }
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { cookie: token, 'content-type':'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] };
  }
  cookie = (await api('/api/admin/login', { username:'admin', password })).cookie;
  const base = '/api/admin/enterprises';
  const add = async (name, creditCode = '') => (await api(base, { name, creditCode })).body.requestId;
  async function run(ids) {
    const response = await api(`${base}/query`, { ids }); assert.equal(response.status,202);
    for (let i=0;i<100;i++) {
      const settings = (await api(`${base}/settings`)).body;
      if (!settings.job.running) return;
      await new Promise(resolve => setTimeout(resolve,5));
    }
    throw new Error('Batch did not finish');
  }
  const rows = async () => (await api(base)).body.rows;
  return { api, base, add, run, rows };
}

test('enterprise name first, code fallback, canonical cache and alias evidence', async t => {
  const calls = [];
  const f = await fixture(t, async keyword => { calls.push(keyword); return keyword === code ? { name:'标准企业有限公司',creditCode:code,legalPerson:'测试法人' } : null; });
  assert.equal(validCreditCode(code), true); assert.equal(validCreditCode('123'), false);
  const id = await f.add('错字企业有限公司', code);
  assert.equal((await f.api(`${f.base}/query`,{ids:[id]})).status,409); assert.equal(calls.length,0);
  await f.api(`${f.base}/settings`,{enabled:true},'PATCH'); await f.run([id]);
  assert.deepEqual(calls,['错字企业有限公司',code]);
  let row = (await f.rows())[0]; assert.equal(row.name,'错字企业有限公司'); assert.equal(row.standard_name,'标准企业有限公司'); assert.equal(row.status,'success');
  const alias = await f.add('错字企业有限公司');
  row = (await f.rows()).find(r=>r.id===alias); assert.equal(row.status,'success'); assert.equal(row.standard_code,code);
  const canonical = await f.add('标准企业有限公司',code);
  assert.equal((await f.rows()).find(r=>r.id===canonical).status,'success'); assert.equal(calls.length,2);
  const history = (await f.api(`${f.base}/${id}/history`)).body;
  assert.ok(history.some(h=>h.source==='aliyun-code' && h.after_json.includes('测试法人')));
});

test('name success avoids code request; service errors never count as wrong names or cause fallback', async t => {
  const calls=[];
  const f=await fixture(t, async keyword=> { calls.push(keyword); if(keyword==='异常公司') throw new Error('secret upstream response'); return {name:keyword,creditCode:code,legalPerson:'法人'}; });
  await f.api(`${f.base}/settings`,{enabled:true},'PATCH');
  const id=await f.add('正确公司',code); await f.run([id]); assert.deepEqual(calls,['正确公司']);
  const errorId=await f.add('异常公司',otherCode); await f.run([errorId]);
  const row=(await f.rows()).find(r=>r.id===errorId); assert.equal(row.status,'error'); assert.ok(!row.reason.includes('secret'));
  assert.deepEqual(calls,['正确公司','异常公司']);
  await f.run([errorId]); assert.equal(calls.length,2,'one-minute cooldown');
});

test('manual corrections propagate aliases; unique names outrank original codes while ambiguous names require review', async t => {
  const f=await fixture(t, async()=>null);
  const id=await f.add('原始公司',code);
  assert.equal((await f.api(`${f.base}/${id}`,{name:'标准公司',creditCode:code,legalPerson:'甲'},'PATCH')).status,200);
  const alias=await f.add('别名公司',code); assert.equal((await f.rows()).find(r=>r.id===alias).status,'success');
  await f.api(`${f.base}/${id}`,{name:'标准公司',creditCode:code,legalPerson:'乙'},'PATCH');
  assert.equal((await f.rows()).find(r=>r.id===alias).legal_person,'乙');
  const conflict=await f.add('标准公司',otherCode); assert.equal((await f.rows()).find(r=>r.id===conflict).status,'success');
  assert.equal((await f.rows()).find(r=>r.id===conflict).credit_code,otherCode);
  assert.equal((await f.rows()).find(r=>r.id===conflict).standard_code,code);
  assert.equal((await f.api(`${f.base}/${conflict}`,{name:'标准公司',creditCode:code,legalPerson:'乙'},'PATCH')).status,200);
  assert.equal((await f.api(`${f.base}/${id}`,{name:'标准公司',creditCode:'123',legalPerson:'乙'},'PATCH')).status,400);
  const two=await f.add('第二公司',otherCode);
  await f.api(`${f.base}/${two}`,{name:'标准公司',creditCode:otherCode,legalPerson:'丙'},'PATCH');
  const ambiguous=await f.add('标准公司'); assert.equal((await f.rows()).find(r=>r.id===ambiguous).status,'review');
});

test('viewer cannot mutate and operator cannot enable paid access; bounded batches and pagination', async t=>{
  const f=await fixture(t,async()=>null);
  for(const role of ['viewer','operator']) {
    await f.api('/api/admin/users',{username:role,password,role});
    const token=(await f.api('/api/admin/login',{username:role,password})).cookie;
    assert.equal((await f.api(`${f.base}/settings`,{enabled:true},'PATCH',token)).status,403);
    if(role==='viewer') {
      assert.equal((await f.api(f.base,{name:'测试'},'POST',token)).status,403);
      assert.equal((await f.api(`${f.base}/query`,{ids:['x']},'POST',token)).status,403);
    }
  }
  assert.equal((await f.api(f.base,undefined,'GET','')).status,401);
  for(let i=0;i<22;i++) await f.add(`测试企业${i}`);
  assert.equal((await f.rows()).length,20);
  assert.equal((await f.api(`${f.base}?page=2`)).body.rows.length,2);
  await f.api(`${f.base}/settings`,{enabled:true},'PATCH');
  assert.equal((await f.api(`${f.base}/query`,{ids:Array(21).fill('x')})).status,400);
});

test('client requires signed proof and live device/system entitlement; disabled paid access remains cache-only',async t=>{
  let paid=0; const f=await fixture(t,async()=>{paid++;return null;});
  const customer=(await f.api('/api/admin/customers',{name:'测试客户'})).body.id;
  const issued=(await f.api('/api/admin/licenses',{customerId:customer,mode:'online',maxDevices:1,expiresAt:Date.now()+86400000,allowedSystems:['government-info'],allowedMatters:{'government-info':catalog.map(m=>m.id)}})).body;
  const deviceId='a'.repeat(64);
  const proof=(await f.api('/api/activate',{key:issued.activationCode,deviceId})).body;
  const body={proof,deviceId,systemId:'government-info',matterId:catalog[0].id,items:[{name:'客户企业',applicantCode:code}]};
  assert.equal((await f.api('/api/enterprises/resolve',{...body,proof:undefined})).status,403);
  assert.equal((await f.api('/api/enterprises/resolve',{...body,deviceId:'b'.repeat(64)})).status,403);
  assert.equal((await f.api('/api/enterprises/resolve',{...body,systemId:'online-car-permit'})).status,403);
  const resolved=await f.api('/api/enterprises/resolve',body); assert.equal(resolved.status,200); assert.equal(resolved.body.results[0].status,'pending'); assert.equal(paid,0);
  const id=resolved.body.results[0].requestId;
  await f.api(`${f.base}/${id}`,{name:'规范客户企业',creditCode:code,legalPerson:'测试法人'},'PATCH');
  const cached=await f.api('/api/enterprises/resolve',body); assert.equal(cached.body.results[0].enterprise.name,'规范客户企业'); assert.equal(paid,0);
  const device=(await f.api('/api/admin/bootstrap')).body.devices[0]; await f.api(`/api/admin/devices/${device.id}/revoke`,{});
  assert.equal((await f.api('/api/enterprises/resolve',body)).status,403);
});

test('licensed client awaits server-side Aliyun fallback and tool scope is authorized separately from systems', async t => {
  const calls=[];
  const f=await fixture(t,async keyword=>{calls.push(keyword);return keyword===code ? {name:'标准公司',creditCode:code,legalPerson:'云端法人'} : null;});
  await f.api(`${f.base}/settings`,{enabled:true},'PATCH');
  const customer=(await f.api('/api/admin/customers',{name:'工具客户'})).body.id;
  const issued=(await f.api('/api/admin/licenses',{customerId:customer,mode:'online',maxDevices:1,expiresAt:Date.now()+86400000,allowedSystems:[],allowedTools:['health-publicity']})).body;
  const deviceId='c'.repeat(64), proof=(await f.api('/api/activate',{key:issued.activationCode,deviceId})).body;
  const body={proof,deviceId,systemId:'health-publicity',matterId:'word-to-publicity',items:[{name:'错字门诊部',creditCode:code}]};
  const resolved=await f.api('/api/enterprises/resolve',body);
  assert.equal(resolved.status,200);assert.equal(resolved.body.results[0].status,'success');assert.equal(resolved.body.results[0].enterprise.legalPerson,'云端法人');
  assert.deepEqual(calls,['错字门诊部',code]);
  const cached=await f.api('/api/enterprises/resolve',body);assert.equal(cached.body.results[0].status,'success');assert.equal(calls.length,2);
  assert.equal((await f.api('/api/enterprises/resolve',{...body,matterId:'unknown'})).status,403);
  assert.equal((await f.api('/api/enterprises/resolve',{...body,systemId:'oversize-transport',matterId:'oversize-transport-return'})).status,403);
  const history=(await f.api(`${f.base}/${resolved.body.results[0].requestId}/history`)).body;
  assert.ok(history.some(entry=>entry.source==='aliyun-code' && entry.actor.startsWith('client:') && entry.after_json.includes('云端法人')));
});

function storeFixture(t, provider) {
  const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
  let clock=Date.now();
  const options={provider,configured:true,audit:()=>{},now:()=>clock,transaction:work=>{
    db.exec('BEGIN IMMEDIATE');try{const result=work();db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}
  }};
  const store=createEnterpriseStore(db,options);db.prepare('UPDATE enterprise_settings SET enabled=1').run();
  t.after(()=>{store.close();db.close();});
  return {db,store,options,advance:duration=>{clock+=duration;},resolve:(items,source='government-info')=>store.resolve(items,source,{username:'client:test-device'})};
}

test('unique cached company name wins a different input code without paying or rewriting the original code', async t => {
  let paid=0;const f=storeFixture(t,async()=>{paid++;throw Error('provider must not run');});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('named','名称优先示例公司',code,'库内法人','manual',1);
  const input={name:'名称优先示例公司',creditCode:otherCode};
  const [value]=await f.resolve([input]);
  assert.equal(value.status,'success');assert.equal(value.enterprise.creditCode,code);assert.equal(value.enterprise.legalPerson,'库内法人');assert.match(value.reason,/原始值已留档/);
  assert.equal(value.matchBasis,'name');
  const raw=f.db.prepare('SELECT * FROM enterprise_requests WHERE id=?').get(value.requestId);
  assert.equal(raw.name,input.name);assert.equal(raw.credit_code,otherCode);assert.equal(raw.attempts,0);assert.equal(paid,0);
  const events=f.db.prepare('SELECT after_json FROM enterprise_history WHERE request_id=?').all(value.requestId);
  assert(events.some(row=>JSON.parse(row.after_json).matchedBy==='name'));
  const histories=events.length;await f.resolve([input]);assert.equal(f.db.prepare('SELECT count(*) n FROM enterprise_history WHERE request_id=?').get(value.requestId).n,histories);
});

test('exact provider name is used even with a different valid supplied code, and does not request that code', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return{name:'云端名称示例公司',creditCode:code,legalPerson:'云端法人'};});
  const [value]=await f.resolve([{name:'云端名称示例公司',creditCode:otherCode}]);
  assert.equal(value.status,'success');assert.equal(value.enterprise.creditCode,code);assert.deepEqual(calls,['云端名称示例公司']);
  assert.equal(value.matchBasis,'name');
  assert.equal(f.db.prepare('SELECT credit_code FROM enterprise_requests WHERE id=?').get(value.requestId).credit_code,otherCode);
  await f.resolve([{name:'云端名称示例公司',creditCode:otherCode}]);assert.equal(calls.length,1);
});

test('a cached input code for another name cannot preempt a successful exact cloud-name query', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return{name:'云端精确名称公司',creditCode:code,legalPerson:'名称法人'};});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('wrong-code','另一个库内公司',otherCode,'不能采用的法人','manual',1);
  const [value]=await f.resolve([{name:'云端精确名称公司',creditCode:otherCode}]);
  assert.equal(value.status,'success');assert.equal(value.enterprise.creditCode,code);assert.equal(value.enterprise.legalPerson,'名称法人');assert.deepEqual(calls,['云端精确名称公司']);
});

test('manual registration defers an unmatched name to name-first lookup when paid queries are available', async t => {
  const calls=[];const f=await fixture(t,async keyword=>{calls.push(keyword);return{name:'登记名称示例公司',creditCode:code,legalPerson:'正确法人'};});
  const other=await f.add('不同名称代码公司',otherCode);await f.api(`${f.base}/${other}`,{name:'不同名称代码公司',creditCode:otherCode,legalPerson:'其他法人'},'PATCH');
  await f.api(`${f.base}/settings`,{enabled:true},'PATCH');
  const id=await f.add('登记名称示例公司',otherCode);assert.equal((await f.rows()).find(row=>row.id===id).status,'pending');assert.deepEqual(calls,[]);
  await f.run([id]);const row=(await f.rows()).find(row=>row.id===id);assert.equal(row.status,'success');assert.equal(row.standard_code,code);assert.equal(row.credit_code,otherCode);assert.deepEqual(calls,['登记名称示例公司']);
});

test('a real cloud-name miss reuses the code cache, while a name error does not fall back', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);if(keyword==='名称服务异常公司')throw Error('private provider error');return null;});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('code-cache','代码命中公司',code,'代码法人','manual',1);
  const [miss]=await f.resolve([{name:'名称未查到公司',creditCode:code}]);assert.equal(miss.status,'success');assert.equal(miss.enterprise.creditCode,code);assert.deepEqual(calls,['名称未查到公司']);
  const [failed]=await f.resolve([{name:'名称服务异常公司',creditCode:code}]);assert.equal(failed.status,'error');assert.equal(failed.enterprise,null);assert.deepEqual(calls,['名称未查到公司','名称服务异常公司']);
});

test('a partial matching name keeps its identity when the provider misses instead of using a different input-code cache', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return null;});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('partial-name-hit','部分名称命中公司',code,'','manual',1);
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('other-code','不相干的代码公司',otherCode,'不能采用的法人','manual',1);
  const [value]=await f.resolve([{name:'部分名称命中公司',creditCode:otherCode}]);assert.equal(value.status,'partial');assert.equal(value.enterprise.id,'partial-name-hit');assert.equal(value.enterprise.creditCode,code);assert.deepEqual(calls,['部分名称命中公司']);
});

test('a fuzzy cloud name hit falls back to the source code; a failed name request does not', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return keyword===otherCode?{name:'代码确认的公司',creditCode:otherCode,legalPerson:'代码法人'}:{name:'另外一家示例公司',creditCode:code,legalPerson:'不能按名称采用的法人'};});
  const [value]=await f.resolve([{name:'未精确匹配公司',creditCode:otherCode}]);
  assert.equal(value.status,'success');assert.equal(value.enterprise.creditCode,otherCode);assert.equal(value.enterprise.legalPerson,'代码法人');assert.deepEqual(calls,['未精确匹配公司',otherCode]);
});

test('name-first accepts a matching company despite different explicit and applicant codes and retains both as evidence', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return{name:keyword,creditCode:code,legalPerson:'名称法人'};});
  const [value]=await f.resolve([{name:'双代码示例公司',creditCode:otherCode,applicantCode:code}]);
  assert.equal(value.status,'success');assert.equal(value.enterprise.creditCode,code);assert.deepEqual(calls,['双代码示例公司']);
  const original=f.db.prepare("SELECT after_json FROM enterprise_history WHERE request_id=? AND source='input-name-first'").get(value.requestId);
  assert.deepEqual(JSON.parse(original.after_json).input,{creditCode:otherCode,applicantCode:code});
});

test('old automatic code reviews recover by unique name at startup without spending and without changing protected reviews', t => {
  let paid=0;const f=storeFixture(t,async()=>{paid++;return null;});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('known','迁移示例公司',code,'既有法人','manual',123);
  const make=(name,source,reason,historySource,rawCode=otherCode)=>{
    const id=f.store.register({name,creditCode:rawCode},source,true).requestId;
    f.db.prepare("UPDATE enterprise_requests SET status='review',enterprise_id=NULL,reason=? WHERE id=?").run(reason,id);
    f.db.prepare('INSERT INTO enterprise_history VALUES(?,?,?,?,?,?,?)').run('fixture-'+id,id,'fixture',historySource,'{}',JSON.stringify({status:'review',reason}),1);
    return id;
  };
  const reason='企业名称匹配，但信用代码冲突，需人工核对';
  const recovered=make('迁移示例公司','government-info',reason,'cache');
  const codeOnly=make('迁移示例公司','oversize-transport','查询返回代码与原始有效信用代码冲突','aliyun-code',credit('91440300111111111'));
  const manual=make('人工保护示例公司','government-info',reason,'manual');
  const unknown=make('其他保护示例公司','government-info','人工待核对','cache');
  const missed=make('未命中迁移公司','government-info','查询返回代码与原始有效信用代码冲突','aliyun-name');
  const canonicalBefore=JSON.stringify(f.db.prepare('SELECT * FROM enterprises').all());
  f.store.close();const upgraded=createEnterpriseStore(f.db,f.options);
  const row=f.db.prepare('SELECT * FROM enterprise_requests WHERE id=?').get(recovered);assert.equal(row.status,'success');assert.equal(row.enterprise_id,'known');assert.equal(row.credit_code,otherCode);
  for(const id of [codeOnly,manual,unknown])assert.equal(f.db.prepare('SELECT status FROM enterprise_requests WHERE id=?').get(id).status,'review');
  assert.equal(f.db.prepare('SELECT status FROM enterprise_requests WHERE id=?').get(missed).status,'pending');
  assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM enterprises').all()),canonicalBefore);assert.equal(paid,0);
  const before=JSON.stringify(f.db.prepare('SELECT * FROM enterprise_history ORDER BY rowid').all());upgraded.close();
  const repeated=createEnterpriseStore(f.db,f.options);assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM enterprise_history ORDER BY rowid').all()),before);repeated.close();
});

test('a later code-first caller cannot receive a prior name-first match for another code', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return null;});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('name-result','跨策略名称公司',code,'名称法人','manual',1);
  const input={name:'跨策略名称公司',creditCode:otherCode};
  const [named]=await f.resolve([input]);assert.equal(named.enterprise.creditCode,code);
  const [coded]=await f.resolve([input],'oversize-transport');assert.equal(coded.status,'not_found');assert.equal(coded.enterprise,null);assert.deepEqual(calls,[otherCode]);
  const [namedAgain]=await f.resolve([input]);assert.equal(namedAgain.status,'success');assert.equal(namedAgain.enterprise.creditCode,code);
  const [codedAgain]=await f.resolve([input],'oversize-transport');assert.equal(codedAgain.enterprise,null);assert.equal(codedAgain.status,'not_found');assert.deepEqual(calls,[otherCode]);
});

test('a partial name cache fills the legal person by name despite a different supplied code', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return{name:'名称缺法人公司',creditCode:code,legalPerson:'补齐法人'};});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('partial-name','名称缺法人公司',code,'','legacy',1);
  const [value]=await f.resolve([{name:'名称缺法人公司',creditCode:otherCode}]);
  assert.equal(value.status,'success');assert.equal(value.enterprise.id,'partial-name');assert.equal(value.enterprise.creditCode,code);assert.equal(value.enterprise.legalPerson,'补齐法人');assert.deepEqual(calls,['名称缺法人公司']);
});

test('code-based canonical updates do not steal an alias linked by name to another enterprise', async t => {
  const f=await fixture(t,async()=>null);
  const first=await f.add('名称保持公司',code);await f.api(`${f.base}/${first}`,{name:'名称保持公司',creditCode:code,legalPerson:'名称法人'},'PATCH');
  const named=await f.add('名称保持公司',otherCode);
  const second=await f.add('另一代码公司',otherCode);await f.api(`${f.base}/${second}`,{name:'另一代码公司',creditCode:otherCode,legalPerson:'代码法人'},'PATCH');
  const row=(await f.rows()).find(r=>r.id===named);assert.equal(row.standard_code,code);assert.equal(row.legal_person,'名称法人');assert.equal(row.credit_code,otherCode);
});

test('cached missing legal person or code is completed, persisted and then reused without a provider call', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return{name:'部分公司',creditCode:code,legalPerson:'补全法人'};});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('partial','部分公司',code,'','legacy',1);
  const completed=await f.resolve([{name:'部分公司',creditCode:code}]);
  assert.equal(completed[0].status,'success');assert.equal(completed[0].enterprise.legalPerson,'补全法人');assert.deepEqual(calls,['部分公司']);
  await f.resolve([{name:'部分公司'}]);assert.equal(calls.length,1);
  f.db.prepare('DELETE FROM enterprise_requests').run();f.db.prepare('DELETE FROM enterprises').run();
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('missing-code','部分公司','','已有法人','legacy',1);
  const missingCode=await f.resolve([{name:'部分公司'}]);
  assert.equal(missingCode[0].status,'review','conflicting legal persons are preserved for review');
  assert.equal(f.db.prepare('SELECT legal_person FROM enterprises').get().legal_person,'已有法人');
  f.db.prepare('UPDATE enterprises SET legal_person=?').run('补全法人');
  f.db.prepare("UPDATE enterprise_requests SET status='partial',queried_at=NULL,reason=''").run();
  f.advance(60_000+1);
  const repaired=await f.resolve([{name:'部分公司'}]);
  assert.equal(repaired[0].status,'success');assert.equal(repaired[0].enterprise.creditCode,code);
  assert.equal(f.db.prepare('SELECT count(*) n FROM enterprises').get().n,1,'repair incomplete entity in place instead of leaving an ambiguous alias');
  assert.equal(calls.length,1,'successful provider keyword response is reused');
});

test('in-flight requests and repeated aliases deduplicate cloud calls; misses/errors survive store restart cooldown', async t => {
  const calls=[];
  const f=storeFixture(t,async keyword=>{calls.push(keyword);await new Promise(resolve=>setTimeout(resolve,10));if(keyword==='异常企业')throw new Error('do not expose provider secret');return null;});
  const input={name:'空结果公司',creditCode:code};
  const [one,two]=await Promise.all([f.resolve([input,input]),f.resolve([input])]);
  assert.equal(one[0].status,'not_found');assert.equal(two[0].status,'not_found');assert.deepEqual(calls,['空结果公司',code]);
  await f.resolve([{name:'另一空结果公司',creditCode:code}]);assert.deepEqual(calls,['空结果公司',code,'另一空结果公司']);
  const failed=await f.resolve([{name:'异常企业',creditCode:otherCode}]);assert.equal(failed[0].status,'error');assert.ok(!failed[0].reason.includes('secret'));assert.equal(calls.at(-1),'异常企业');
  f.store.close();const resumed=createEnterpriseStore(f.db,f.options);
  await resumed.resolve([input,{name:'异常企业',creditCode:otherCode}],'government-info',{username:'client:test'});assert.equal(calls.length,4);
  f.advance(15*60_000+1);await resumed.resolve([{name:'异常企业',creditCode:otherCode}],'government-info',{username:'client:test'});assert.equal(calls.length,5);
  resumed.close();
});

test('90 companies resolve with bounded provider concurrency and the minute budget protects additional requests', async t => {
  let active=0,maximum=0,calls=0;
  const f=storeFixture(t,async keyword=>{active++;maximum=Math.max(maximum,active);calls++;await new Promise(resolve=>setTimeout(resolve,1));active--;
    if(keyword.startsWith('错字'))return null;return{name:`标准企业${keyword}`,creditCode:keyword,legalPerson:'法人'};});
  const inputs=Array.from({length:90},(_,i)=>({name:`错字企业${i}`,creditCode:credit('91440300'+String(i).padStart(9,'0'))}));
  const results=await f.resolve(inputs);assert.equal(results.length,90);assert.ok(results.every(value=>value.status==='success'));assert.equal(calls,180);assert.ok(maximum<=4);
  await f.resolve(inputs);assert.equal(calls,180);
  for(let i=0;i<60;i++)f.db.prepare('INSERT INTO enterprise_provider_queries(keyword,status,result_json,queried_at) VALUES(?,?,?,?)').run(`limit-${i}`,'not_found','',Date.now());
  const limited=await f.resolve([{name:'预算限制企业'}]);assert.equal(limited[0].status,'pending');assert.match(limited[0].reason,/安全限额/);assert.equal(calls,180);
});

test('oversize exact credit-code cache ignores conflicting names and ambiguous aliases without a provider call', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return null;});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('correct','同名运输公司',code,'正确法人','manual',1);
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('different','同名运输公司',otherCode,'另一法人','manual',1);
  const resolved=await f.resolve([{name:'同名运输公司',creditCode:code},{name:'过期错字名称',creditCode:code}],'oversize-transport');
  assert.ok(resolved.every(value=>value.status==='success' && value.enterprise.id==='correct' && value.enterprise.legalPerson==='正确法人'));
  assert(resolved.every(value=>value.matchBasis==='code'));
  assert.equal(calls.length,0);
  const ordinary=await f.resolve([{name:'同名运输公司',creditCode:otherCode}],'online-car-permit');
  assert.equal(ordinary[0].status,'review','other systems keep their existing name ambiguity rule');
  assert.equal(calls.length,0);
});

test('oversize valid source code queries only that code and can resolve despite a different cached name match', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return{name:'规范运输企业',creditCode:code,legalPerson:'源代码法人'};});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('same-name','错误旧名称',otherCode,'不能使用的法人','manual',1);
  const resolved=await f.resolve([{name:'错误旧名称',creditCode:code}],'oversize-transport');
  assert.equal(resolved[0].status,'success');assert.equal(resolved[0].enterprise.creditCode,code);assert.equal(resolved[0].enterprise.legalPerson,'源代码法人');
  assert.deepEqual(calls,[code]);
  assert.equal(f.db.prepare('SELECT legal_person FROM enterprises WHERE id=?').get('same-name').legal_person,'不能使用的法人');
  const history=f.db.prepare('SELECT source FROM enterprise_history WHERE request_id=?').all(resolved[0].requestId);
  assert.ok(history.some(row=>row.source==='aliyun-code'));
});

test('oversize code miss never guesses by name, and code conflicts require review without replacing source evidence', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return keyword===code ? null : {name:'同名企业',creditCode:code,legalPerson:'其他企业法人'};});
  const missing=await f.resolve([{name:'同名企业',creditCode:code}],'oversize-transport');
  assert.equal(missing[0].status,'not_found');assert.equal(missing[0].enterprise,null);assert.match(missing[0].reason,/未按名称/);assert.deepEqual(calls,[code]);
  const conflict=await f.resolve([{name:'原系统企业',creditCode:otherCode}],'oversize-transport');
  assert.equal(conflict[0].status,'review');assert.match(conflict[0].reason,/原始有效信用代码冲突/);assert.equal(conflict[0].enterprise,null);
  assert.equal(f.db.prepare('SELECT credit_code FROM enterprise_requests WHERE id=?').get(conflict[0].requestId).credit_code,otherCode);
  assert.equal(f.db.prepare('SELECT count(*) n FROM enterprises').get().n,0);
  await f.resolve([{name:'原系统企业',creditCode:otherCode}],'oversize-transport');assert.deepEqual(calls,[code,otherCode],'review records do not automatically retry');
});

test('oversize absent or invalid code falls back to name; a validated applicant code is used before name', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return{name:keyword===otherCode ? '证件号运输企业' : keyword,creditCode:keyword===otherCode ? otherCode : code,legalPerson:'法人'};});
  const byName=await f.resolve([{name:'没有代码公司',creditCode:'123456'}],'oversize-transport');
  assert.equal(byName[0].status,'success');assert.deepEqual(calls,['没有代码公司']);
  const byApplicant=await f.resolve([{name:'旧名称',creditCode:'无效',applicantCode:otherCode}],'oversize-transport');
  assert.equal(byApplicant[0].status,'success');assert.equal(byApplicant[0].enterprise.creditCode,otherCode);assert.deepEqual(calls,['没有代码公司',otherCode]);
  const conflict=await f.resolve([{name:'冲突代码公司',creditCode:code,applicantCode:otherCode}],'oversize-transport');
  assert.equal(conflict[0].status,'review');assert.match(conflict[0].reason,/申请证件号不一致/);assert.equal(calls.length,2);
});

test('oversize uses the current resolve source, not the request creator or another strategy cooldown', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);if(keyword==='跨系统错误名称')throw new Error('private provider error');return{name:'正确运输企业',creditCode:code,legalPerson:'法人'};});
  const input={name:'跨系统错误名称',creditCode:code};
  const first=await f.resolve([input],'government-info');assert.equal(first[0].status,'error');
  const second=await f.resolve([input],'oversize-transport');assert.equal(second[0].status,'success');assert.equal(second[0].requestId,first[0].requestId);
  assert.deepEqual(calls,['跨系统错误名称',code]);
  assert.equal(f.db.prepare('SELECT source_system FROM enterprise_requests WHERE id=?').get(first[0].requestId).source_system,'government-info');
  assert.deepEqual(f.db.prepare('SELECT strategy FROM enterprise_resolution_queries ORDER BY strategy').all().map(row=>row.strategy),['code-first','name-first']);
});

test('name-first not-found cooldown does not suppress oversize strategy, while shared provider misses remain cached', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return null;});const input={name:'尚未收录公司',creditCode:code};
  const ordinary=await f.resolve([input],'government-info');assert.equal(ordinary[0].status,'not_found');assert.deepEqual(calls,['尚未收录公司',code]);
  const oversize=await f.resolve([input],'oversize-transport');assert.equal(oversize[0].status,'not_found');assert.match(oversize[0].reason,/未按名称/);
  assert.equal(f.db.prepare('SELECT attempts FROM enterprise_requests').get().attempts,2,'the current code policy executes despite the earlier name policy cooldown');
  assert.equal(f.db.prepare('SELECT count(*) n FROM enterprise_resolution_queries').get().n,2);
  assert.deepEqual(calls,['尚未收录公司',code],'the global exact-code negative cache prevents another paid query');
  f.store.close();const resumed=createEnterpriseStore(f.db,f.options);
  await resumed.resolve([input],'oversize-transport',{username:'client:test'});assert.equal(f.db.prepare('SELECT attempts FROM enterprise_requests').get().attempts,2,'per-policy cooldown persists after restart');
  assert.equal(calls.length,2);resumed.close();
});

test('oversize partial code cache supplements the missing legal person by code and preserves existing canonical fields', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);return{name:'规范企业',creditCode:code,legalPerson:'补充法人'};});
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('partial','规范企业',code,'','manual',1);
  const resolved=await f.resolve([{name:'错误企业名',creditCode:code}],'oversize-transport');
  assert.equal(resolved[0].status,'success');assert.equal(resolved[0].enterprise.id,'partial');assert.equal(resolved[0].enterprise.name,'规范企业');assert.equal(resolved[0].enterprise.legalPerson,'补充法人');assert.deepEqual(calls,[code]);
  await f.resolve([{name:'另一个别名',creditCode:code}],'oversize-transport');assert.equal(calls.length,1);
});

test('concurrent strategies do not share request execution/results while exact provider keywords remain globally deduplicated', async t => {
  const calls=[];const f=storeFixture(t,async keyword=>{calls.push(keyword);await new Promise(resolve=>setTimeout(resolve,10));if(keyword==='并发错误名称')throw new Error('private error');return{name:'规范并发运输公司',creditCode:code,legalPerson:'并发法人'};});
  const input={name:'并发错误名称',creditCode:code};
  const [ordinary,oversize]=await Promise.all([f.resolve([input],'online-car-permit'),f.resolve([input],'oversize-transport')]);
  assert.equal(ordinary[0].status,'error','first caller receives its own result rather than a later strategy success');
  assert.equal(oversize[0].status,'success');assert.equal(oversize[0].enterprise.creditCode,code);assert.deepEqual(calls,['并发错误名称',code]);
  const sharedCode=credit('91440300111111111');
  // Two aliases with the same source code must still share the global provider boundary.
  const concurrent=storeFixture(t,async keyword=>{calls.push(keyword);await new Promise(resolve=>setTimeout(resolve,10));return{name:'共享代码公司',creditCode:sharedCode,legalPerson:'共享法人'};});
  const [one,two]=await Promise.all([concurrent.resolve([{name:'别名一',creditCode:sharedCode}],'oversize-transport'),concurrent.resolve([{name:'别名二',creditCode:sharedCode}],'oversize-transport')]);
  assert.equal(one[0].status,'success');assert.equal(two[0].status,'success');assert.equal(calls.filter(value=>value===sharedCode).length,1);
});

test('oversize preserves an existing review and manual fields even when the provider responds during a correction', async t => {
  let release;const started=new Promise(resolve=>{release=resolve;});let finish;
  const f=storeFixture(t,async()=>{release();return new Promise(resolve=>{finish=resolve;});});
  const input={name:'人工维护公司',creditCode:code};const inflight=f.resolve([input],'oversize-transport');await started;
  const request=f.db.prepare('SELECT * FROM enterprise_requests').get();
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('manual','人工维护公司',code,'人工法人','manual',1);
  f.db.prepare("UPDATE enterprise_requests SET enterprise_id='manual',status='success' WHERE id=?").run(request.id);
  finish({name:'人工维护公司',creditCode:code,legalPerson:'云端不同法人'});
  const corrected=await inflight;assert.equal(corrected[0].status,'success');assert.equal(corrected[0].enterprise.legalPerson,'人工法人');
  f.db.prepare("UPDATE enterprise_requests SET status='review',reason='人工待核对' WHERE id=?").run(request.id);
  const protectedResult=await f.resolve([input],'oversize-transport');assert.equal(protectedResult[0].status,'review');assert.equal(protectedResult[0].reason,'人工待核对');assert.equal(protectedResult[0].enterprise,null);
});

test('authorized oversize client source selects code-first without adding a user-controlled priority field', async t => {
  const calls=[];const f=await fixture(t,async keyword=>{calls.push(keyword);return{name:'授权运输企业',creditCode:code,legalPerson:'法人'};});
  await f.api(`${f.base}/settings`,{enabled:true},'PATCH');
  const customer=(await f.api('/api/admin/customers',{name:'大件运输客户'})).body.id;
  const issued=(await f.api('/api/admin/licenses',{customerId:customer,mode:'online',maxDevices:1,expiresAt:Date.now()+86400000,allowedSystems:['oversize-transport'],allowedMatters:{'oversize-transport':['oversize-transport-return']}})).body;
  const deviceId='d'.repeat(64),proof=(await f.api('/api/activate',{key:issued.activationCode,deviceId})).body;
  const body={proof,deviceId,systemId:'oversize-transport',matterId:'oversize-transport-return',items:[{name:'旧运输企业名称',creditCode:code}]};
  const resolved=await f.api('/api/enterprises/resolve',body);assert.equal(resolved.status,200);assert.equal(resolved.body.results[0].status,'success');assert.deepEqual(calls,[code]);
  assert.equal((await f.api('/api/enterprises/resolve',{...body,systemId:'online-car-permit'})).status,403);
});

test('strategy cooldown migration is additive and idempotent without changing enterprise, request, history or provider cache rows', t => {
  const f=storeFixture(t,async()=>null);
  f.db.prepare('INSERT INTO enterprises(id,name,credit_code,legal_person,source,updated_at) VALUES(?,?,?,?,?,?)').run('existing','已维护公司',code,'已维护法人','manual',123);
  const request=f.store.register({name:'已维护公司',creditCode:code});
  f.db.prepare("UPDATE enterprise_requests SET status='review',reason='待人工核对',attempts=3,queried_at=456 WHERE id=?").run(request.requestId);
  f.db.prepare('INSERT INTO enterprise_provider_queries VALUES(?,?,?,?)').run(code,'not_found','',456);
  f.store.close();f.db.exec('DROP TABLE enterprise_resolution_queries');
  const tables=['enterprises','enterprise_requests','enterprise_history','enterprise_provider_queries','enterprise_settings'];
  const snapshot=()=>tables.map(table=>[table,JSON.stringify(f.db.prepare(`SELECT * FROM ${table}`).all())]);
  const before=snapshot();
  const upgraded=createEnterpriseStore(f.db,f.options);assert.deepEqual(snapshot(),before);upgraded.close();
  assert.equal(f.db.prepare('SELECT count(*) n FROM enterprise_resolution_queries').get().n,0);
  const repeated=createEnterpriseStore(f.db,f.options);assert.deepEqual(snapshot(),before);repeated.close();
});

test('Aliyun adapter encodes keywords and separates HTTP/business/malformed failures from empty results',async()=>{
  let captured;
  const provider=aliyunProvider('fixture-only',async(url,options)=>{captured={url,options};return new Response(JSON.stringify({data:{data:{companyName:'测试公司',creditNo:code,legalPerson:'法人'}}}));});
  assert.equal((await provider('公司 & 名称')).creditCode,code);
  assert.equal(new URL(captured.url).searchParams.get('keyword'),'公司 & 名称'); assert.equal(captured.options.redirect,'error');
  assert.equal(await aliyunProvider('x',async()=>new Response(JSON.stringify({data:{data:{}}})))('x'),null);
  await assert.rejects(aliyunProvider('x',async()=>new Response('private',{status:403}))('x'),/HTTP 403/);
  await assert.rejects(aliyunProvider('x',async()=>new Response(JSON.stringify({code:500,msg:'private'})))('x'),/业务错误/);
  await assert.rejects(aliyunProvider('x',async()=>new Response('not json'))('x'),/格式异常/);
});

test('manual revalidation preserves successful data until explicit confirmation and audits old values', async t => {
  let calls = 0, legalPerson = '原法人';
  const f = await fixture(t, async () => { calls++; return { name: '核验测试公司', creditCode: code, legalPerson }; });
  await f.api(`${f.base}/settings`, { enabled: true }, 'PATCH');
  const id = await f.add('核验测试公司', code); await f.run([id]);
  const original = (await f.rows()).find(row => row.id === id);
  assert.equal(calls, 1); assert(original.last_verified_at > 0);
  const wait = async () => { for (let n = 0; n < 100; n++) { if (!(await f.api(`${f.base}/settings`)).body.job.running) return; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error('revalidation timeout'); };
  legalPerson = '新法人'; await f.run([id]); assert.equal(calls, 1, 'normal queries reuse complete data without paid refresh');
  assert.equal((await f.api(`${f.base}/revalidate`, { ids: [id] })).status, 202); await wait();
  let row = (await f.rows()).find(row => row.id === id);
  assert.equal(calls, 2); assert.equal(row.status, 'success'); assert.equal(row.legal_person, '原法人'); assert.equal(row.revalidation_status, 'different');
  assert.equal(row.last_verified_at, original.last_verified_at);
  const proposal = JSON.parse(row.proposal_json); assert.equal(proposal.legalPerson, '新法人'); assert.equal(proposal.expected.legalPerson, '原法人');
  const history = (await f.api(`${f.base}/${id}/history`)).body;
  assert(history.some(item => item.source === 'manual-revalidation' && item.before_json.includes('原法人') && item.after_json.includes('新法人')));
  assert.equal((await f.api(`${f.base}/${id}`, { ...proposal, expected: { ...proposal.expected, legalPerson: 'outdated' } }, 'PATCH')).status, 409);
  assert.equal((await f.api(`${f.base}/${id}`, proposal, 'PATCH')).status, 200);
  row = (await f.rows()).find(item => item.id === id); assert.equal(row.legal_person, '新法人'); assert.equal(row.proposal_json, '');
  const before = row.last_verified_at;
  assert.equal((await f.api(`${f.base}/revalidate`, { ids: [id] })).status, 202); await wait();
  row = (await f.rows()).find(item => item.id === id); assert.equal(row.revalidation_status, 'same'); assert(row.last_verified_at >= before);
  const settings = (await f.api(`${f.base}/settings`)).body;
  assert.equal(settings.statistics.providerRequests, 3); assert(settings.statistics.libraryHits >= 1);
});

test('revalidation provider errors do not downgrade canonical records; aged cache is visible without automatic spend', async t => {
  let fail = false;
  const f = await fixture(t, async () => { if (fail) throw new Error('private upstream error'); return { name: '失败核验测试公司', creditCode: code, legalPerson: '原法人' }; });
  await f.api(`${f.base}/settings`, { enabled: true }, 'PATCH'); const id = await f.add('失败核验测试公司', code); await f.run([id]); fail = true;
  assert.equal((await f.api(`${f.base}/revalidate`, { ids: [id] })).status, 202);
  for (let n = 0; n < 100 && (await f.api(`${f.base}/settings`)).body.job.running; n++) await new Promise(resolve => setTimeout(resolve, 5));
  const row = (await f.rows()).find(item => item.id === id);
  assert.equal(row.status, 'success'); assert.equal(row.legal_person, '原法人'); assert.equal(row.revalidation_status, 'error'); assert(!row.revalidation_reason.includes('private'));
  let calls = 0; const cached = storeFixture(t, async () => { calls++; return { name: '旧缓存公司', creditCode: otherCode, legalPerson: '已有法人' }; });
  let values = await cached.resolve([{ name: '旧缓存公司' }]); assert.equal(values[0].enterprise.freshness, 'current');
  cached.advance(365 * 86400000); values = await cached.resolve([{ name: '旧缓存公司' }]);
  assert.equal(calls, 1); assert.equal(values[0].enterprise.freshness, 'stale'); assert.equal(cached.store.settings().statistics.libraryHits, 1);
});
