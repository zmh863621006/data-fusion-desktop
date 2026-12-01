import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { NodeSqliteDriver } from '../core/storage/database';
import { TaskEngine } from '../core/tasks/engine';
import { RentalIntakeService } from './rental-intake-service';
import { emptyRentalIntakeData, rentalIntakeGroups, validateRentalIntakeData } from '../core/rental-intake/schema';
import type { RentalIntakeCreate } from '../core/rental-intake/workflow-types';
import type { RentalIntakeSourceInput, RentalIntakeSourceState, RentalIntakeSourceResult } from './rental-intake-source';

let db: NodeSqliteDriver, tasks: TaskEngine, service: RentalIntakeService;
const authorize = vi.fn(async (_matter: string) => {}), session = vi.fn(async () => ({status:'authenticated'}));
const state = (input: RentalIntakeSourceInput): RentalIntakeSourceState => ({fingerprint:'fixture:'+input.data.fields.address,
  draftNumber:'fixture-draft',matterName:'房屋租赁登记备案',missingFields:[],missingMaterials:[],warnings:[],canSubmit:true});
const source = {
  inspect:vi.fn(async (input:RentalIntakeSourceInput)=>state(input)), fill:vi.fn(async (input:RentalIntakeSourceInput)=>state(input)),
  submit:vi.fn(async (input:RentalIntakeSourceInput):Promise<RentalIntakeSourceResult>=>({state:'accepted',receiveNumber:'FIXTURE-ACCEPT-001',message:'合成受理结果',source:state(input)})),
  reconcile:vi.fn(async (input:RentalIntakeSourceInput):Promise<RentalIntakeSourceResult>=>({state:'accepted',receiveNumber:'FIXTURE-ACCEPT-001',message:'合成核对结果',source:state(input)})),
};
async function blankWord(){const z=new JSZip();z.file('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>深圳市房屋租赁登记备案申请表</w:t></w:r></w:p></w:body></w:document>');return z.generateAsync({type:'nodebuffer'})}
function complete(address='合成测试路1号') {
  const data=emptyRentalIntakeData('rental-registration');
  for(const group of rentalIntakeGroups('rental-registration')){
    const records=group.key==='fields'?[data.fields]:data[group.key];
    for(const record of records)for(const field of group.fields) record[field.key]=field.options?.[0].value
      ??(field.type==='date'?'2026-12-01':field.type==='number'?'100':/phone$/i.test(field.key)?'13800000000':'合成资料');
  }
  data.fields.address=address;expect(validateRentalIntakeData('rental-registration',data)).toEqual([]);return data;
}
async function input(address?:string):Promise<RentalIntakeCreate>{const p=await service.importWord('rental-registration',await blankWord(),'合成申请表.docx');return{matterId:'rental-registration',importId:p.importId,data:complete(address),applicantSide:'landlord',applicantIndex:0,baseExtra:{},materialsConfirmed:true}}
async function idle(){await vi.waitFor(()=>expect(tasks.list().every(t=>!['running','queued'].includes(t.status))).toBe(true),{timeout:5000})}
beforeEach(async()=>{
  vi.clearAllMocks();authorize.mockResolvedValue();session.mockResolvedValue({status:'authenticated'});
  source.inspect.mockImplementation(async i=>state(i));source.fill.mockImplementation(async i=>state(i));
  source.submit.mockImplementation(async i=>({state:'accepted',receiveNumber:'FIXTURE-ACCEPT-001',message:'合成受理结果',source:state(i)}));
  source.reconcile.mockImplementation(async i=>({state:'accepted',receiveNumber:'FIXTURE-ACCEPT-001',message:'合成核对结果',source:state(i)}));
  db=new NodeSqliteDriver(':memory:');tasks=new TaskEngine(undefined,3);
  service=new RentalIntakeService({database:db,tasks,source,authorize,session,businessOperation:f=>f()});await service.initialize();
});
afterEach(async()=>{await service.stop();await tasks.stop();await db.close()});

it('imports offline, surfaces missing fields, and revalidates all renderer edits before creating a job',async()=>{
  session.mockResolvedValue({status:'logged-out'});const p=await service.importWord('rental-registration',await blankWord(),'空白.docx');
  expect(p.issues.length).toBeGreaterThan(30);expect(source.inspect).not.toHaveBeenCalled();
  const value={matterId:'rental-registration',importId:p.importId,data:p.data,applicantSide:'landlord',applicantIndex:0,baseExtra:{},materialsConfirmed:true};
  await expect(service.create(value)).rejects.toThrow('补齐');
  expect((await service.state('rental-registration')).total).toBe(0);
  await expect(service.create({...value,data:complete()})).rejects.toThrow('登录');
});
it('requires a native import for the same matter, explicit materials, a real applicant, and authorized corporate extras',async()=>{
  const value=await input();await expect(service.create({...value,importId:'fabricated'})).rejects.toThrow('过期');
  await expect(service.create({...value,materialsConfirmed:false})).rejects.toThrow('材料');
  await expect(service.create({...value,applicantIndex:20})).rejects.toThrow('不存在');
  const corp=structuredClone(value);corp.data.landlords[0].type='单位';corp.data.landlords[0].idType='统一社会信用代码';
  await expect(service.create(corp)).rejects.toThrow('法人');
  await expect(service.create({...value,baseExtra:{script:'arbitrary'}})).rejects.toThrow('补充信息');
});
it('journals intent before submitting and accepts only an explicit returned receipt',async()=>{
  source.submit.mockImplementation(async i=>{
    const row=await db.get<{intent_at:number;phase:string}>('SELECT intent_at,phase FROM rental_intake_jobs');
    expect(row?.intent_at).toBeGreaterThan(0);expect(row?.phase).toBe('running');
    return {state:'accepted',receiveNumber:'FIXTURE-ACCEPT-001',message:'合成受理结果',source:state(i)};
  });
  const job=await service.create(await input());await idle();
  const result=await service.detail(job.id);expect(result.job).toMatchObject({phase:'accepted',receiveNumber:'FIXTURE-ACCEPT-001'});
  expect(result.steps.every(s=>s.state==='done')).toBe(true);expect(source.submit).toHaveBeenCalledTimes(1);
  await expect(service.continue(job.id)).rejects.toThrow('提交记录');
  await service.reconcile(job.id);expect(source.reconcile).not.toHaveBeenCalled();
});
it('retains an ambiguous submission and only reconciles it, never resubmits on retry',async()=>{
  source.submit.mockRejectedValueOnce(new Error('timeout'));
  const job=await service.create(await input());await idle();expect((await service.detail(job.id)).job.phase).toBe('unknown');
  await expect(service.continue(job.id)).rejects.toThrow('提交记录');await expect(service.cancel(job.id)).rejects.toThrow('已提交');
  expect((await service.reconcile(job.id)).phase).toBe('accepted');expect(source.submit).toHaveBeenCalledTimes(1);
});
it('waits for an asynchronous page receipt with read-only checks and a single original submit',async()=>{
  source.submit.mockImplementationOnce(async i=>({state:'unknown',message:'合成异步处理中',source:state(i)}));
  const job=await service.create(await input());await idle();
  expect((await service.detail(job.id)).job.phase).toBe('accepted');
  expect(source.submit).toHaveBeenCalledTimes(1);expect(source.reconcile).toHaveBeenCalledTimes(1);
});
it('pauses for source materials and continues the same draft after correction',async()=>{
  source.fill.mockImplementationOnce(async i=>({...state(i),canSubmit:false,missingMaterials:['租赁合同']}));
  const job=await service.create(await input());await idle();expect((await service.detail(job.id)).job.phase).toBe('needs-materials');
  expect(tasks.list().find(task=>task.details?.rentalIntakeJobId===job.id)?.status).toBe('paused');
  expect(source.submit).not.toHaveBeenCalled();await service.continue(job.id);await idle();
  expect((await service.detail(job.id)).job.phase).toBe('accepted');expect(source.inspect.mock.calls[1][0]).toHaveProperty('data');
});
it('continues the same queued application after its login expires, without ever marking the paused step complete',async()=>{
  tasks.setConcurrency(0);const job=await service.create(await input());
  session.mockResolvedValue({status:'logged-out'});tasks.setConcurrency(1);await idle();
  expect((await service.detail(job.id)).job.phase).toBe('waiting-login');
  expect(tasks.list().find(task=>task.details?.rentalIntakeJobId===job.id)).toMatchObject({status:'paused',progress:{current:0}});
  expect(source.submit).not.toHaveBeenCalled();
  session.mockResolvedValue({status:'authenticated'});await service.continue(job.id);await idle();
  expect((await service.detail(job.id)).job.phase).toBe('accepted');expect(source.submit).toHaveBeenCalledTimes(1);
});

it('restores a local draft with edits and a fresh native import after restart, and clears it only after task creation',async()=>{
  const drafts = new Map<string,import('../core/rental-intake/workflow-types').StoredRentalIntakeDraft>();
  const draftStore = { load: vi.fn(async (id:string)=>structuredClone(drafts.get(id)??null)),
    save: vi.fn(async(id:string,value:import('../core/rental-intake/workflow-types').StoredRentalIntakeDraft)=>{drafts.set(id,structuredClone(value));}),
    clear: vi.fn(async(id:string)=>{drafts.delete(id);}) };
  service=new RentalIntakeService({database:db,tasks,source,authorize,session,businessOperation:f=>f(),draftStore});await service.initialize();
  const value=await input('本机草稿专用路');
  const saved=await service.saveDraft({...value,applicantSide:'',baseExtra:{handlerPhone:'0013800000000'}});
  expect(saved.expiresAt-saved.savedAt).toBe(24*60*60_000);expect(source.submit).not.toHaveBeenCalled();
  expect(JSON.stringify(drafts.get(value.matterId))).not.toContain('materialsConfirmed');
  service=new RentalIntakeService({database:db,tasks,source,authorize,session,businessOperation:f=>f(),draftStore});await service.initialize();
  const restored=await service.restoreDraft(value.matterId);expect(restored!.preview.importId).not.toBe(value.importId);
  expect(restored!.input).toMatchObject({data:{fields:{address:'本机草稿专用路'}},applicantSide:'',baseExtra:{handlerPhone:'0013800000000'}});
  expect(await service.restoreDraft('rental-sublease')).toBeNull();expect(source.submit).not.toHaveBeenCalled();
  await service.create({...value,importId:restored!.preview.importId});await idle();
  expect(drafts.has(value.matterId)).toBe(false);expect(source.submit).toHaveBeenCalledTimes(1);
});

it('expires a saved draft and refuses a fabricated import capability or cross-matter draft',async()=>{
  const load=vi.fn(),save=vi.fn(async()=>{}),clear=vi.fn(async()=>{});
  service=new RentalIntakeService({database:db,tasks,source,authorize,session,businessOperation:f=>f(),draftStore:{load,save,clear}});await service.initialize();
  const value=await input();await expect(service.saveDraft({...value,importId:'fabricated'})).rejects.toThrow('导入记录');
  load.mockResolvedValue({version:1,matterId:'rental-sublease',expiresAt:Date.now()+1000});
  expect(await service.restoreDraft(value.matterId)).toBeNull();expect(clear).toHaveBeenCalledWith(value.matterId);
  load.mockResolvedValue({version:1,matterId:value.matterId,expiresAt:Date.now()-1});
  expect(await service.restoreDraft(value.matterId)).toBeNull();expect(source.submit).not.toHaveBeenCalled();
});
it('prevents a second job from writing the same source draft',async()=>{
  const a=await service.create(await input()),b=await service.create(await input());await idle();
  expect((await service.detail(a.id)).job.phase).toBe('accepted');expect((await service.detail(b.id)).job.phase).toBe('needs-review');
  expect(source.fill).toHaveBeenCalledTimes(1);expect(source.submit).toHaveBeenCalledTimes(1);
});
it('serializes intake jobs with source collection tasks and rechecks auth before each write stage',async()=>{
  let release!:()=>void;const blocker=new Promise<void>(done=>release=done);
  source.fill.mockImplementationOnce(async i=>{await blocker;return state(i)});
  const a=await service.create(await input('合成甲路'));await vi.waitFor(()=>expect(source.fill).toHaveBeenCalledTimes(1));
  const b=await service.create(await input('合成乙路'));const collect=vi.fn(async()=>{});
  const [entry]=await tasks.enqueueBatch([{name:'合成回流',metadata:{type:'data-return',systemId:'shenzhen-one-window'},executor:collect}]);
  expect(source.inspect).toHaveBeenCalledTimes(1);expect(collect).not.toHaveBeenCalled();
  release();await idle();await entry.completion;expect((await service.detail(a.id)).job.phase).toBe('accepted');expect((await service.detail(b.id)).job.phase).toBe('accepted');
  expect(authorize.mock.calls.length).toBeGreaterThan(10);
});
it('recovers pre-submit interruptions separately from unresolved write intent',async()=>{
  const value=await input();const now=Date.now();
  for(const [id,intent] of [['before',null],['after',now]] as const)await db.run(`INSERT INTO rental_intake_jobs(id,matter_id,file_name,input_json,phase,created_at,updated_at,steps_json,intent_at) VALUES(?,?,?,?,'running',?,?,?,?)`,[id,value.matterId,'合成.docx',JSON.stringify(value),now,now,'[]',intent]);
  await service.initialize();expect((await service.detail('before')).job.phase).toBe('interrupted');expect((await service.detail('after')).job.phase).toBe('unknown');
  expect(source.submit).not.toHaveBeenCalled();
});
