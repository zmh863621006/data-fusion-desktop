import { createHash } from 'node:crypto';
import type { DatabaseDriver } from '../storage/database';
import type { QueryCheckpoint } from './types';
const DAY=86_400_000;
const stable=(v:unknown):string=>Array.isArray(v)?'['+v.map(stable).join(',')+']':v&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable((v as Record<string,unknown>)[k])).join(',')+'}':JSON.stringify(v)??'null';
const digest=(v:unknown)=>createHash('sha256').update(stable(v)).digest('hex');
/** Only explicit retries inherit a journal. Fresh queries always read the source again. */
export class QueryCheckpointStore {
 constructor(private readonly db:DatabaseDriver,private readonly now=Date.now){}
 async initialize(){await this.db.exec(`CREATE TABLE IF NOT EXISTS query_checkpoints(task_id TEXT NOT NULL,scope_hash TEXT NOT NULL,day TEXT NOT NULL,rows_json TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(task_id,day));`);
  await this.db.run('DELETE FROM query_checkpoints WHERE created_at<?',[this.now()-DAY]);}
 open(input:{taskId:string;resumeTaskId?:string;systemId:string;matterId:string;filters:Record<string,unknown>;session:unknown}):QueryCheckpoint&{clear():Promise<void>}{
  const scope=digest([input.systemId,input.matterId,input.filters,input.session]);
  const save=async(day:string,rows:readonly Record<string,unknown>[])=>{
   if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||rows.length>200_000)throw new Error('日分片检查点无效');
   const json=JSON.stringify(rows);if(Buffer.byteLength(json)>32*1024*1024)throw new Error('日分片过大，请缩小查询范围');
   await this.db.run('INSERT INTO query_checkpoints(task_id,scope_hash,day,rows_json,created_at) VALUES(?,?,?,?,?) ON CONFLICT(task_id,day) DO UPDATE SET scope_hash=excluded.scope_hash,rows_json=excluded.rows_json,created_at=excluded.created_at',[input.taskId,scope,day,json,this.now()]);
  };
  return{save,load:async day=>{
   if(!input.resumeTaskId)return null;
   const row=await this.db.get<{rows_json:string}>('SELECT rows_json FROM query_checkpoints WHERE task_id=? AND scope_hash=? AND day=? AND created_at>=?',[input.resumeTaskId,scope,day,this.now()-DAY]);
   if(!row)return null;let value:unknown;try{value=JSON.parse(row.rows_json);}catch{return null;}
   if(!Array.isArray(value)||value.some(r=>!r||typeof r!=='object'||Array.isArray(r)))return null;
   await save(day,value);return value;
  },clear:async()=>{await this.db.run('DELETE FROM query_checkpoints WHERE task_id=? OR task_id=?',[input.taskId,input.resumeTaskId??input.taskId]);}};
 }
}
