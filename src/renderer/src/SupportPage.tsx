import { useEffect, useState } from 'react';
import type { SupportApi, SupportReport } from '../../core/diagnostics/support';
import { AppIcon } from './AppIcon';
import './SupportPage.css';
export function SupportPage({ api, onClose }: { api: SupportApi; onClose(): void }) {
  const [report, setReport] = useState<SupportReport | null>(null), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  useEffect(() => { let active = true; void api.inspect().then(value => { if (active) setReport(value); }).catch(() => { if (active) setMessage('读取运行信息失败，请重新打开此页面。'); }); return () => { active = false; }; }, [api]);
  const exportPackage = async () => { if (busy) return; setBusy(true); setMessage('');
    try { const result = await api.exportPackage(); if (result) setMessage(`诊断包已保存：${result.path}`); }
    catch { setMessage('诊断包导出失败，请确认保存位置可写后重试。'); } finally { setBusy(false); }
  };
  return <section className="support-page" aria-label="帮助与支持">
    <header className="support-header"><div><span>帮助与支持</span><h1>让问题更容易解决</h1><p>将运行信息与脱敏日志整理为一个文件，便于维护人员定位问题。</p></div><button className="secondary" onClick={onClose}>返回设置</button></header>
    <section className="panel support-card"><div className="support-card-heading"><AppIcon name="document" size={24} /><div><h2>导出诊断包</h2><p>包含应用、启动与安装日志，以及最近任务的状态摘要。</p></div></div>
      <p className="support-privacy">不包含本地台账、原始申请文件、账号密码或登录会话。文件仅保存在你选择的位置。</p>
      <button className="primary" disabled={busy} onClick={() => void exportPackage()}><AppIcon name="download" size={17} />{busy ? '正在整理…' : '导出诊断包'}</button>
      {message && <p className="support-message" role="status">{message}</p>}
    </section>
    <section className="panel support-card"><h2>当前运行信息</h2>{report ? <dl className="support-details"><div><dt>业务版本</dt><dd>{report.businessVersion}</dd></div><div><dt>基础环境</dt><dd>{report.shellVersion}</dd></div><div><dt>系统与架构</dt><dd>{report.platform} · {report.arch}</dd></div><div><dt>发布通道</dt><dd>{report.channel === 'internal' ? '内部试用' : '正式版'}</dd></div>{report.context.licenseReference && <div><dt>授权编号</dt><dd>{report.context.licenseReference}</dd></div>}{report.startup.code && <div><dt>最近启动故障</dt><dd>{report.startup.code}</dd></div>}</dl> : <p className="muted">正在读取运行信息…</p>}</section>
  </section>;
}
