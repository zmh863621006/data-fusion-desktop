import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RentalIntakePage } from '../../src/renderer/src/RentalIntakePage';
import { emptyRentalIntakeData, rentalIntakeGroups, validateRentalIntakeData } from '../../src/core/rental-intake/schema';
import type { RentalIntakeApi, RentalIntakeJob } from '../../src/core/rental-intake/workflow-types';
import type { RentalIntakeMatterId } from '../../src/core/rental-intake/types';
import '../../src/renderer/src/styles.css';

const fixtureWindow = window as typeof window & { fixture: { created: number; reconciled: number; continued: number; cancelled: number; imported: number; switchMatter(): void } };
const now = Date.now();
const unknown: RentalIntakeJob = { id: 'synthetic-unknown', matterId: 'rental-registration', fileName: '上次申请表.docx', applicant: '测试申请人', address: '测试街道示例路1号', phase: 'unknown', receiveNumber: null, error: '模拟提交后未收到响应', createdAt: now - 10_000, updatedAt: now - 5_000 };
let jobs = [unknown];
fixtureWindow.fixture = { created: 0, reconciled: 0, continued: 0, cancelled: 0, imported: 0, switchMatter() {} };
function filled(matterId: RentalIntakeMatterId) {
  const data = emptyRentalIntakeData(matterId);
  for (const group of rentalIntakeGroups(matterId)) for (const row of group.key === 'fields' ? [data.fields] : data[group.key]) for (const field of group.fields) {
    row[field.key] = field.options?.[0]?.value ?? (field.type === 'date' ? '2026-12-01' : field.type === 'number' ? '100' : field.key.toLowerCase().includes('phone') ? '13800138000' : '测试资料');
  }
  data.landlords[0].name = '测试出租人'; data.tenants[0].name = '测试承租人';
  data.landlords[0].idNumber = '001234567890123456'; data.fields.address = '';
  return data;
}
const api: RentalIntakeApi = {
  async importWord(matterId) { fixtureWindow.fixture.imported++; const data = filled(matterId); return { importId: 'fixture-import', fileName: '填写好的申请表.docx', data, issues: validateRentalIntakeData(matterId, data), warnings: [] }; },
  async create(input) { fixtureWindow.fixture.created++; const job: RentalIntakeJob = { id: 'synthetic-created', matterId: input.matterId, fileName: '填写好的申请表.docx', applicant: '测试出租人', address: input.data.fields.address, phase: 'accepted', receiveNumber: 'SYNTHETIC-ACCEPTED-001', error: null, createdAt: now, updatedAt: now }; jobs = [job, ...jobs]; return job; },
  async state(matterId) { const matching = jobs.filter(job => job.matterId === matterId); return { jobs: matching, total: matching.length }; },
  async detail(id) { const job = jobs.find(job => job.id === id)!; return { job, data: filled(job.matterId), steps: [{ key: 'fill', label: '填写业务表单', state: 'done', message: '已完成模拟填写' }, { key: 'submit', label: '提交受理', state: job.phase === 'accepted' ? 'done' : 'failed', message: job.phase === 'accepted' ? '已确认模拟受理编号' : '请核对原系统结果' }] }; },
  async cancel(id) { fixtureWindow.fixture.cancelled++; return jobs.find(job => job.id === id)!; },
  async continue(id) { fixtureWindow.fixture.continued++; return jobs.find(job => job.id === id)!; },
  async reconcile(id) { fixtureWindow.fixture.reconciled++; const job = jobs.find(job => job.id === id)!; job.phase = 'accepted'; job.receiveNumber = 'SYNTHETIC-RECONCILED-001'; job.error = null; return job; },
};
function Fixture() {
  const [matterId, setMatterId] = useState<RentalIntakeMatterId>('rental-registration');
  fixtureWindow.fixture.switchMatter = () => setMatterId(id => id === 'rental-registration' ? 'rental-sublease' : 'rental-registration');
  return <main style={{ height: '100vh', overflow: 'auto', padding: 24, background: '#f5f5f7' }}><RentalIntakePage matterId={matterId} sessionStatus="authenticated" onLogin={() => {}} api={api} /></main>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
