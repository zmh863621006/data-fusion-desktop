import { beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => Promise<any>>(),
  run: vi.fn(async (_name: unknown, _executor: unknown, _metadata: unknown) => ({ id: 'date-test', status: 'completed', result: { total: 0 } })),
  requireLicense: vi.fn(async () => ({})), audit: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: class {}, session: {},
  ipcMain: { handle: (channel: string, handler: any) => f.handlers.set(channel, handler) } }));
vi.mock('./runtime', () => ({ appRuntime: { plugins: { get: () => plugin }, requireLicense: f.requireLicense, tasks: { run: f.run }, audit: f.audit } }));
import { createGuangdongHrssPlugin } from '../plugins/guangdong-hrss';
import { registerIpcHandlers } from './ipc';
import { IPC_CHANNELS } from '../core/ipc/channels';
const plugin = createGuangdongHrssPlugin({ now: () => Date.parse('2026-11-05T01:00:00Z') });
const frame = {}, event = { sender: { id: 7, mainFrame: frame }, senderFrame: frame };
beforeEach(() => { vi.clearAllMocks(); f.handlers.clear(); registerIpcHandlers(() => 7); });

it('serializes two department menus while separating existing date rules from unverified street adapters', async () => {
  const matters = await f.handlers.get(IPC_CHANNELS.mattersList)!(event, 'guangdong-hrss');
  expect(matters).toHaveLength(36); expect(() => structuredClone(matters)).not.toThrow();
  expect(matters.every((matter: any) => matter.querySchema.length === 2)).toBe(true);
  const existing = matters.filter((matter: any) => !matter.id.startsWith('street-'));
  expect(existing.filter((matter: any) => matter.dateFilter?.mode === 'pending').map((matter:any)=>matter.id).sort()).toEqual(['one-time-job-expansion-subsidy','poverty-alleviation-personnel']);
  const streetClones=matters.filter((matter:any)=>matter.id.startsWith('street-'));
  const available=streetClones.filter((matter:any)=>matter.queryAvailable!==false);
  const protectedMatters=streetClones.filter((matter:any)=>matter.queryAvailable===false);
  expect(available).toHaveLength(10);expect(protectedMatters).toHaveLength(4);
  expect(available.every((matter:any)=>matter.dateFilter?.mode==='applied'&&matter.dateFilter.message.includes('申请日期'))).toBe(true);
  expect(protectedMatters.every((matter:any)=>matter.dateFilter?.mode==='pending')).toBe(true);
  const poverty=matters.find((matter:any)=>matter.id==='poverty-alleviation-personnel');
  expect(poverty.dateFilter.message).toBe('');
  expect(poverty.defaultFilters).toEqual({startDate:'2026-11-01',endDate:'2026-11-05'});
  const streetMatters = matters.filter((matter: any) => matter.departmentId === 'subdistrict-office');
  expect(streetMatters).toHaveLength(18);
  expect(streetMatters.filter((matter: any) => !matter.id.startsWith('street-')).every((matter: any) => matter.dateFilter.mode==='applied')).toBe(true);
});

it('saves effective remote dates and their business-specific basis', async () => {
  for (const matter of plugin.matters.filter(item => item.queryAvailable !== false)) {
    await f.handlers.get(IPC_CHANNELS.matterRun)!(event, plugin.id, matter.id, { page: 1, pageSize: 200,
      filters: { startDate: '2026-10-01', endDate: '2026-10-31' } });
    const metadata = f.run.mock.lastCall![2] as { details: Record<string, unknown> };
    expect(metadata.details).toMatchObject({ requestedStartDate: '2026-10-01', requestedEndDate: '2026-10-31' });
    if (!['one-time-job-expansion-subsidy','poverty-alleviation-personnel'].includes(matter.id)) expect(metadata.details).toMatchObject({ dateFilterStatus: 'applied', startDate: '2026-10-01', endDate: '2026-10-31', dateBasisLabel:expect.any(String) });
    else {
      expect(metadata.details.dateFilterStatus).toBe('pending');
      expect(metadata.details).not.toHaveProperty('startDate'); expect(metadata.details).not.toHaveProperty('endDate');
      if(matter.id==='poverty-alleviation-personnel') expect(metadata.details.dateScope).toBe('original-list-no-date');
    }
  }
  expect(f.run).toHaveBeenCalledTimes(plugin.matters.filter(item=>item.queryAvailable!==false).length);
});

it('rejects bad date ranges and caller-supplied integration flags before creating a task', async () => {
  const run = f.handlers.get(IPC_CHANNELS.matterRun)!;
  for (const filters of [
    { startDate: '2026-11-05', endDate: '2026-11-01' }, { startDate: '2026-02-30', endDate: '2026-03-01' },
    { startDate: '2026-11-01', endDate: '2026-11-05', dateFilterStatus: 'applied' },
  ]) await expect(run(event, plugin.id, 'job-seeking-startup-subsidy', { page: 1, pageSize: 200, filters })).rejects.toThrow();
  expect(f.run).not.toHaveBeenCalled();
});
