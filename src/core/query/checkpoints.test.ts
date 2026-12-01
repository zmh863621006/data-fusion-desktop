import { afterEach, describe, expect, it } from 'vitest';
import { NodeSqliteDriver } from '../storage/database';
import { QueryCheckpointStore } from './checkpoints';
let db:NodeSqliteDriver|undefined;
afterEach(async()=>{await db?.close();db=undefined;});
describe('readonly day checkpoints',()=>{
 it('requires explicit retry and identical account, matter and filters; empty days are reusable',async()=>{
  db=new NodeSqliteDriver(':memory:');const store=new QueryCheckpointStore(db);await store.initialize();
  const base={taskId:'original',systemId:'equipment',matterId:'use',filters:{endDate:'2026-12-01',startDate:'2026-12-01'},session:{token:'private-fixture'}};
  await store.open(base).save('2026-12-01',[]);
  expect(await store.open({...base,taskId:'fresh'}).load('2026-12-01')).toBeNull();
  expect(await store.open({...base,taskId:'retry',resumeTaskId:'original',filters:{startDate:'2026-12-01',endDate:'2026-12-01'}}).load('2026-12-01')).toEqual([]);
  for(const patch of [{session:{token:'other'}},{matterId:'other'},{filters:{startDate:'2026-11-01'}}]){
   expect(await store.open({...base,...patch,taskId:'new',resumeTaskId:'original'}).load('2026-12-01')).toBeNull();
  }
  expect(JSON.stringify(await db.all('SELECT * FROM query_checkpoints'))).not.toContain('private-fixture');
 });
 it('expires old days and copies complete days through repeated explicit retries',async()=>{
  db=new NodeSqliteDriver(':memory:');let now=100;const store=new QueryCheckpointStore(db,()=>now);await store.initialize();
  const base={taskId:'one',systemId:'s',matterId:'m',filters:{},session:{id:'a'}};await store.open(base).save('2026-12-01',[{id:1}]);
  expect(await store.open({...base,taskId:'two',resumeTaskId:'one'}).load('2026-12-01')).toEqual([{id:1}]);
  const last=store.open({...base,taskId:'three',resumeTaskId:'two'});expect(await last.load('2026-12-01')).toEqual([{id:1}]);await last.clear();
  expect((await db.all('SELECT * FROM query_checkpoints'))).toHaveLength(1);
  now+=86400001;expect(await store.open({...base,taskId:'four',resumeTaskId:'one'}).load('2026-12-01')).toBeNull();
  await store.initialize();expect(await db.all('SELECT * FROM query_checkpoints')).toEqual([]);
 });
});
