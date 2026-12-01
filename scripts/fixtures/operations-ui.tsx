import { createRoot } from 'react-dom/client';
import { App } from '../../src/renderer/src/App';
import { DEFAULT_ONE_WINDOW_SCHEDULE } from '../../src/core/one-window/scheduler';
import type { LocalMaintenanceState } from '../../src/core/maintenance/types';
import { EQUIPMENT_SYSTEM_ID, USE_REGISTRATION } from '../../src/plugins/guangdong-special-equipment/catalog';
import { ONE_WINDOW_SYSTEM_ID, ONE_WINDOW_MATTERS } from '../../src/plugins/shenzhen-one-window/catalog';
import '../../src/renderer/src/styles.css';

const now = Date.now(), fixture = { calls: [] as string[], resumed: [] as string[], failDiagnostics: false,failSidebar:false };
(window as any).operationsFixture = fixture;
const count = (method: string) => fixture.calls.push(method);
const originalTabs = { tabs: [], activeSystemId: null };
const session = (systemId: string) => ({ systemId, status: 'authenticated', displayName: '隔离测试账号' });
const systemRows = [
  { id: EQUIPMENT_SYSTEM_ID, name: '广东省特种设备电子监管系统', version: '1.0.0', workspaceMode: 'return-ledger' },
  { id: ONE_WINDOW_SYSTEM_ID, name: '深圳市一窗综合服务受理系统', version: '1.0.0', workspaceMode: 'detail-ledger' },
];
const equipmentMatter = { ...USE_REGISTRATION, executionMode: 'one-click-return', querySchema: [
  { key: 'startDate', label: '开始日期', type: 'date' }, { key: 'endDate', label: '结束日期', type: 'date' },
], uniqueKey: ['sourceRecordId'], defaultFilters: { startDate: '2026-11-23', endDate: '2026-11-29', city: '440300' } };
const windowMatter = { ...ONE_WINDOW_MATTERS[0], executionMode: 'one-click-return', querySchema: [], uniqueKey: ['bsnum'] };
const grant = { licenseId: 'UI-ONLY-LICENSE', customerName: '隔离界面测试', expiresAt: now + 86_400_000, activationMode: 'online',
  allowedSystems: systemRows.map(row => row.id), allowedTools: [], allowedMatters: { [EQUIPMENT_SYSTEM_ID]: [equipmentMatter.id], [ONE_WINDOW_SYSTEM_ID]: [windowMatter.id] },
  allowExport: true, allowAutoSync: true, allowAutoUpdate: false };
const license = () => ({ state: 'active', deviceId: 'UI-ONLY-DEVICE', grant });
const tasks = [
  { id: 'paused-task-0001', type: 'rental-intake', systemId: EQUIPMENT_SYSTEM_ID, matterId: equipmentMatter.id, name: '辅助受理 / 等待登录', status: 'paused', createdAt: now - 120_000, finishedAt: now, progress: { current: 2, total: 5, message: '请重新登录后继续处理' } },
  { id: 'failed-task-0002', type: 'data-return', systemId: EQUIPMENT_SYSTEM_ID, matterId: equipmentMatter.id, name: '特种设备 / 使用登记', status: 'failed', createdAt: now - 60_000, finishedAt: now, error: '原系统暂时无法连接', details: { returnContext: { filters: { startDate: '2026-11-23', endDate: '2026-11-29' } } }, progress: { current: 2, total: 7, message: '已完成 2 天，可继续回流' } },
  { id: 'cancelled-task-0003', type: 'data-return', systemId: EQUIPMENT_SYSTEM_ID, matterId: equipmentMatter.id, name: '特种设备 / 使用登记', status: 'cancelled', createdAt: now - 50_000, finishedAt: now, details: { returnContext: { filters: { startDate: '2026-11-23', endDate: '2026-11-29' } } }, progress: { current: 1, total: 7, message: '已取消，可继续回流' } },
];
let maintenance: LocalMaintenanceState = { automatic: true, backups: [{ id: 'fixture-backup-1', createdAt: now, version: '1.1.16', bytes: 12_400_000 }], databaseBytes: 42_500_000, exportBytes: 560_000_000, updateBytes: 220_000_000, freeBytes: 28 * 1024 ** 3, lowSpace: false, pendingUploads: 2, unresolvedAutomation: 1 };
const filters = { dateType: 'received' as const, startDate: '2026-11-23', endDate: '2026-11-29', state: '' };
const plan = { matterId: windowMatter.id, schedule: { ...DEFAULT_ONE_WINDOW_SCHEDULE }, filters, nextRunAt: null, lastRunAt: now, lastSuccessDate: filters.endDate };
const batches = ['uploaded', 'pending', 'uploading', 'failed', 'no-data'].map((status, i) => ({ taskId: `window-batch-${i}`, matterId: windowMatter.id, createdAt: now - i * 60_000, total: status === 'no-data' ? 0 : 3, partialCount: 0, fileName: status === 'no-data' ? '' : '大型户外广告审批.xlsx', filePath: status === 'no-data' ? '' : 'D:\\应用\\exports\\大型户外广告审批.xlsx', uploadStatus: status, uploadError: status === 'failed' ? '网络暂时不可用，请重新上传' : null, uploadedAt: status === 'uploaded' ? now : null, objectKey: 'fixture/storage/key-must-not-render', queryFilters: filters }));
const forbid = async () => { count('FORBIDDEN-business-operation'); throw new Error('Smoke must never query a source or create a business task'); };
const api = {
  startup: { ready: async () => true, failed: async () => {} },
  license: { status: async () => license(), refresh: async () => license(), copyIdentifier: async () => {} },
  components: { list: async () => systemRows.map(row => ({ ...row, kind: 'system', authorized: true })) },
  systems: {setSidebarCollapsed:async()=>{count('systems.setSidebarCollapsed');if(fixture.failSidebar)throw new Error('fixture layout unavailable');}, list: async () => systemRows.map(row => ({ ...row, session: session(row.id) })), session: async (id: string) => session(id), tabs: async () => originalTabs, activateTab: async () => originalTabs, onTabsChanged: () => () => {}, onSessionChanged: () => () => {}, login: forbid },
  matters: { list: async (id: string) => [id === EQUIPMENT_SYSTEM_ID ? equipmentMatter : windowMatter], run: forbid, query: forbid, runBatch: forbid },
  tasks: { list: async () => tasks, page: async ({ systemId, matterId }: any) => { const rows = tasks.filter(row => row.systemId === systemId && row.matterId === matterId); return { rows, total: rows.length }; }, cancel: forbid,
    resume: async (id: string) => { count('tasks.resume'); fixture.resumed.push(id); return { taskId: 'fixture-resumed-0004' }; } },
  records: { list: async () => ({ rows: [], total: 0 }), onChanged: () => () => {} },
  settings: { get: async () => ({ locale: 'zh-CN', retainAuditDays: 180, autoCheckUpdates: true, defaultPageSize: 20, taskConcurrency: 2 }) },
  audit: { list: async () => [] },
  updates: { state: async () => ({ status: 'up-to-date', currentVersion: '1.1.16', shellVersion: '1.1.0', kind: 'business', channel: 'internal', automatic: true, installMode: 'startup', message: '当前已是最新版本' }), onChanged: () => () => {} },
  diagnostics: { report: async (...args: unknown[]) => { count('diagnostics.report'); console.error('Renderer reported', ...args); } },
  support: { inspect: async () => { count('support.inspect'); return { generatedAt: now, businessVersion: '1.1.16', shellVersion: '1.1.0', platform: 'win32', arch: 'x64', electronMajor: 44, channel: 'internal', context: { licenseReference: 'UI-ONLY-LICENSE' }, startup: {}, files: [] }; },
    exportPackage: async () => { count('support.exportPackage'); if (fixture.failDiagnostics) throw new Error('fixture disk unavailable'); return { path: 'D:\\诊断包\\数据融合助手-诊断包.zip', files: 3, entries: 20 }; } },
  maintenance: { state: async () => { count('maintenance.state'); return structuredClone(maintenance); }, backup: async () => { count('maintenance.backup'); maintenance.backups.unshift({ id: 'fixture-backup-2', createdAt: now + 1000, version: '1.1.16', bytes: 12_400_000 }); return structuredClone(maintenance); }, automatic: async (enabled: boolean) => { count('maintenance.automatic'); maintenance.automatic = enabled; return structuredClone(maintenance); }, exportBackup: async () => { count('maintenance.exportBackup'); return { path: 'D:\\备份\\业务资料.zip' }; }, previewRestore: async () => { count('maintenance.previewRestore'); return null; }, restore: forbid, archive: async (days: number) => { count(`maintenance.archive.${days}`); return { removedTasks: 12, backupId: 'fixture-before-archive' }; } },
  oneWindow: { state: async () => ({ deliveryMode: 'workbook', plan, running: false, batches, batchTotal: batches.length, sessionStatus: 'authenticated' }), records: async () => ({ rows: [], total: 0 }), run: forbid,
    retry: async (id: string) => { count('oneWindow.retry'); const batch = batches.find(b => b.taskId === id)!; batch.uploadStatus = 'uploaded'; batch.uploadError = null; return batch; } },
};
window.desktopApi = api as unknown as Window['desktopApi'];
createRoot(document.getElementById('root')!).render(<App />);
