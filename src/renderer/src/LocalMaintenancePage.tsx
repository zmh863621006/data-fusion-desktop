import { useEffect, useState } from 'react';
import type { LocalMaintenanceState, MaintenanceApi } from '../../core/maintenance/types';
import './LocalMaintenancePage.css';
const size=(n:number|null)=>n===null?'暂无法读取':n>=1024**3?`${(n/1024**3).toFixed(1)} GB`:`${(n/1024**2).toFixed(1)} MB`;
const stamp=(n:number)=>new Date(n).toLocaleString('zh-CN',{hour12:false});
export function LocalMaintenancePage({api,onClose}:{api:MaintenanceApi;onClose():void}){
 const [state,setState]=useState<LocalMaintenanceState|null>(null),[busy,setBusy]=useState(''),[message,setMessage]=useState(''),[days,setDays]=useState(90);
 const load=()=>api.state().then(setState);
 useEffect(()=>{let live=true;void api.state().then(s=>{if(live)setState(s);}).catch(e=>{if(live)setMessage(e instanceof Error?e.message:'资料状态暂时无法读取');});return()=>{live=false;};},[api]);
 async function action(key:string,run:()=>Promise<void>){if(busy)return;setBusy(key);setMessage('');try{await run();await load();}catch(e){setMessage(e instanceof Error?e.message:'操作未完成，请稍后重试');}finally{setBusy('');}}
 return <div className="local-maintenance-page"><header className="page-header"><div><h1>资料备份与空间</h1><p>保护本机台账、任务和人工修改，管理历史资料。</p></div><button className="secondary" onClick={onClose}>返回设置</button></header>
  {message&&<p className="message" role="status">{message}</p>}
  {state?.lowSpace&&<p className="inline-error" role="alert">可用空间不足，建议先将备份导出到其他磁盘，再归档不再使用的历史任务。</p>}
  <section className="panel"><div className="panel-head"><div><h2>业务资料备份</h2><p>包含本地台账、人工修改、任务及批次数据。导出备份可用于换机恢复。</p></div><button className="primary" disabled={Boolean(busy)} onClick={()=>void action('backup',async()=>{await api.backup();setMessage('业务资料备份已完成');})}>{busy==='backup'?'正在备份…':'立即备份'}</button></div>
   <label className="maintenance-toggle"><input type="checkbox" disabled={!state||Boolean(busy)} checked={state?.automatic??true} onChange={e=>void action('automatic',async()=>{setState(await api.automatic(e.target.checked));})}/><span>应用运行期间每天自动备份，保留最近 7 份</span></label>
   {state?.lastError&&<p role="alert" className="inline-error">{state.lastError}</p>}
   <div className="table-wrap"><table><thead><tr><th>备份时间</th><th>业务版本</th><th>数据大小</th><th>操作</th></tr></thead><tbody>{state?.backups.map(b=><tr key={b.id}><td>{stamp(b.createdAt)}</td><td>{b.version}</td><td>{size(b.bytes)}</td><td><button className="link-button" disabled={Boolean(busy)} onClick={()=>void action('export',async()=>{const result=await api.exportBackup(b.id);if(result)setMessage('可迁移备份已导出');})}>导出备份</button></td></tr>)}{!state?.backups.length&&<tr><td colSpan={4}>暂无备份，完成首次备份后可在此导出。</td></tr>}</tbody></table></div>
  </section>
  <section className="panel"><div className="panel-head"><div><h2>恢复与换机</h2><p>选择已导出的备份，核对记录数后恢复。当前资料会先备份，完成后重新启动；恢复的定时任务需要重新开启。</p></div><button className="secondary" disabled={Boolean(busy)} onClick={()=>void action('restore',async()=>{const preview=await api.previewRestore();if(preview)await api.restore(preview.id);})}>选择备份并核对</button></div><p className="muted">换机后使用本机有效授权，原系统账号需重新登录。历史未上传文件会随导出备份一并恢复可读取的原批次文件。</p></section>
  <section className="panel"><h2>空间使用</h2><dl className="maintenance-capacity"><div><dt>业务数据库</dt><dd>{size(state?.databaseBytes??0)}</dd></div><div><dt>导出文件</dt><dd>{size(state?.exportBytes??0)}</dd></div><div><dt>更新与安装资料</dt><dd>{size(state?.updateBytes??0)}</dd></div><div><dt>磁盘可用</dt><dd>{size(state?.freeBytes??null)}</dd></div></dl>
   <p className="muted">待上传批次 {state?.pendingUploads??0} 个 · 待处理自动化任务 {state?.unresolvedAutomation??0} 个</p>
   <div className="maintenance-archive"><div><h3>归档较早的任务快照</h3><p>先备份再清理已结束的旧任务快照，保留合并台账、人工修改、最近成功批次及上传和受理记录。</p></div><label>保留最近<select value={days} disabled={Boolean(busy)} onChange={e=>setDays(Number(e.target.value))}><option value={90}>90 天</option><option value={180}>180 天</option><option value={365}>365 天</option></select></label><button className="secondary" disabled={Boolean(busy)} onClick={()=>void action('archive',async()=>{const result=await api.archive(days);if(result.backupId)setMessage(`已备份，归档 ${result.removedTasks} 个历史任务快照`);})}>备份并归档</button></div>
  </section>
 </div>;
}
