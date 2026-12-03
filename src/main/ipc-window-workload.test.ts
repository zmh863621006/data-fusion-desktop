import { beforeEach, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => Promise<unknown>>(),
  read: vi.fn(async () => ({})), access: vi.fn(async () => ({ scopeKey: 'test', allowExport: true })), export: vi.fn(async () => null), folder: vi.fn(async () => 'safe-directory'), openFolder: vi.fn(async () => {}),
  contents: 9 as number | undefined, open: vi.fn(), close: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { handle: (channel: string, listener: any) => f.handlers.set(channel, listener) }, BrowserWindow: class {} }));
vi.mock('./runtime', () => ({ appRuntime: { windowWorkload: f.read, windowWorkloadAccess: f.access, exportWindowWorkload: f.export, exportFolder: f.folder } }));
vi.mock('./export-folder', () => ({ openExportFolder: f.openFolder }));
import { registerIpcHandlers } from './ipc';
import { IPC_CHANNELS } from '../core/ipc/channels';
const frame = {}, event = (id: number, main = true) => ({ sender: { id, mainFrame: frame }, senderFrame: main ? frame : {} });
beforeEach(() => { vi.clearAllMocks(); f.handlers.clear(); f.contents = 9; f.read.mockResolvedValue({});
  registerIpcHandlers(() => 7, { windowWorkload: { contentsId: () => f.contents, open: f.open, close: f.close },
    hrssDashboard: { contentsId: () => 8, open: vi.fn(), close: vi.fn() } }); });

it('accepts only the main app and this dashboard main frame for data and exports', async () => {
  for (const channel of [IPC_CHANNELS.windowWorkloadGet, IPC_CHANNELS.windowWorkloadAccess, IPC_CHANNELS.windowWorkloadExport]) {
    const invoke = f.handlers.get(channel)!;
    await invoke(event(7), {}); await invoke(event(9), {});
    for (const rejected of [event(8), event(10), event(7, false), event(9, false)]) await expect(invoke(rejected, {})).rejects.toThrow('非受信');
  }
  expect(f.read).toHaveBeenCalledTimes(2); expect(f.export).toHaveBeenCalledTimes(2);
  expect(f.access).toHaveBeenCalledTimes(2);
  f.contents = undefined;
  await expect(f.handlers.get(IPC_CHANNELS.windowWorkloadGet)!(event(9), {})).rejects.toThrow('非受信');
});

it('checks authorization before opening and lets only the dashboard close itself', async () => {
  const open = f.handlers.get(IPC_CHANNELS.windowWorkloadOpen)!;
  await open(event(7)); expect(f.open).toHaveBeenCalledOnce();
  await expect(open(event(9))).rejects.toThrow('非受信');
  f.read.mockRejectedValueOnce(new Error('LICENSE_MATTER_DENIED'));
  await expect(open(event(7))).rejects.toThrow('LICENSE_'); expect(f.open).toHaveBeenCalledOnce();
  const close = f.handlers.get(IPC_CHANNELS.windowWorkloadClose)!;
  await close(event(9)); expect(f.close).toHaveBeenCalledOnce();
  await expect(close(event(7))).rejects.toThrow('非看板');
  await expect(close(event(9, false))).rejects.toThrow('非看板');
});

it('uses the fixed application export directory even from the dedicated dashboard', async () => {
  const folder = f.handlers.get(IPC_CHANNELS.windowWorkloadFolder)!;
  await folder(event(9), 'verified-export.xlsx');
  expect(f.folder).toHaveBeenCalledExactlyOnceWith('verified-export.xlsx');
  expect(f.openFolder).toHaveBeenCalledExactlyOnceWith('verified-export.xlsx', 'safe-directory');
  await expect(folder(event(8), 'untrusted')).rejects.toThrow('非受信');
});
