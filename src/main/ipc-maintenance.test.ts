import { beforeEach, expect, it, vi } from 'vitest';
const f=vi.hoisted(()=>({handlers:new Map<string,(e:any,...args:any[])=>Promise<any>>(),maintenance:vi.fn(),state:vi.fn(),backup:vi.fn(),exportBackup:vi.fn(),previewRestore:vi.fn(),stageRestore:vi.fn(),archive:vi.fn(),dialogOpen:vi.fn(),dialogSave:vi.fn(),confirm:vi.fn(),restart:vi.fn(),business:vi.fn(),draftSave:vi.fn(),draftRestore:vi.fn(),draftClear:vi.fn(),rental:vi.fn()}));
vi.mock('electron',()=>({BrowserWindow:class{},ipcMain:{handle:(k:string,v:any)=>f.handlers.set(k,v)},dialog:{showOpenDialog:f.dialogOpen,showSaveDialog:f.dialogSave,showMessageBox:f.confirm}}));
vi.mock('./runtime',()=>({appRuntime:{
 maintenance:()=>{f.maintenance();return{state:f.state,backup:f.backup,exportBackup:f.exportBackup,previewRestore:f.previewRestore,archive:f.archive};},
 stageDataRestore:f.stageRestore,rentalIntake:()=>{f.rental();return{restoreDraft:f.draftRestore,saveDraft:f.draftSave,clearDraft:f.draftClear};},
}}));
import { IPC_CHANNELS } from '../core/ipc/channels';
import { registerIpcHandlers } from './ipc';
import { RENTAL_INTAKE_MATTERS } from '../core/rental-intake/schema';
const frame={},event={sender:{id:9,mainFrame:frame},senderFrame:frame};
beforeEach(()=>{vi.clearAllMocks();f.handlers.clear();f.business.mockImplementation(work=>work());registerIpcHandlers(()=>9,{businessOperation:f.business,restartForRestore:f.restart});});
it.each([IPC_CHANNELS.maintenanceState,IPC_CHANNELS.maintenanceBackup,IPC_CHANNELS.maintenanceExport,IPC_CHANNELS.maintenancePreviewRestore,IPC_CHANNELS.maintenanceRestore,IPC_CHANNELS.maintenanceArchive,IPC_CHANNELS.rentalDraftSave,IPC_CHANNELS.rentalDraftRestore,IPC_CHANNELS.rentalDraftClear])('rejects foreign windows and child frames before maintenance access at %s',async channel=>{
 for(const spoofed of [{...event,senderFrame:{}},{...event,sender:{id:10,mainFrame:frame}}])await expect(f.handlers.get(channel)!(spoofed,'id')).rejects.toThrow('非受信');
 expect(f.maintenance).not.toHaveBeenCalled();expect(f.rental).not.toHaveBeenCalled();expect(f.stageRestore).not.toHaveBeenCalled();
});
it('only uses the native chosen restore path and requires a recorded preview and final confirmation',async()=>{
 const restore=f.handlers.get(IPC_CHANNELS.maintenanceRestore)!;
 await expect(restore(event,'invented')).rejects.toThrow('先选择');expect(f.stageRestore).not.toHaveBeenCalled();
 const preview={id:'preview-id',createdAt:1,version:'1.1.22',records:4,tasks:8,exports:1};
 f.dialogOpen.mockResolvedValue({canceled:false,filePaths:['C:/native/selected.dfbackup']});f.previewRestore.mockResolvedValue(preview);
 expect(await f.handlers.get(IPC_CHANNELS.maintenancePreviewRestore)!(event,'C:/renderer/injected.dfbackup')).toEqual(preview);
 expect(f.previewRestore).toHaveBeenCalledExactlyOnceWith('C:/native/selected.dfbackup');
 f.confirm.mockResolvedValueOnce({response:0});await restore(event,preview.id);expect(f.stageRestore).not.toHaveBeenCalled();
 f.confirm.mockResolvedValueOnce({response:1});await restore(event,preview.id);expect(f.stageRestore).toHaveBeenCalledExactlyOnceWith(preview.id);expect(f.restart).toHaveBeenCalledTimes(1);
 await expect(restore(event,preview.id)).rejects.toThrow('先选择');
});
it('does not report a cancelled backup export or archive as completed and keeps maintenance outside the business lock',async()=>{
 f.dialogSave.mockResolvedValue({canceled:true});expect(await f.handlers.get(IPC_CHANNELS.maintenanceExport)!(event,'backup-id')).toBeNull();expect(f.exportBackup).not.toHaveBeenCalled();
 f.confirm.mockResolvedValue({response:0});expect(await f.handlers.get(IPC_CHANNELS.maintenanceArchive)!(event,90)).toEqual({removedTasks:0,backupId:''});expect(f.archive).not.toHaveBeenCalled();
 await f.handlers.get(IPC_CHANNELS.maintenanceBackup)!(event);expect(f.backup).toHaveBeenCalledOnce();expect(f.business).not.toHaveBeenCalled();
});
it('runs encrypted-draft mutations through the lifecycle lock and rejects invalid matters',async()=>{
 const id=RENTAL_INTAKE_MATTERS[0].id,input={matterId:id};
 await f.handlers.get(IPC_CHANNELS.rentalDraftSave)!(event,input);expect(f.business).toHaveBeenCalledOnce();expect(f.draftSave).toHaveBeenCalledExactlyOnceWith(input);
 await expect(f.handlers.get(IPC_CHANNELS.rentalDraftRestore)!(event,'invalid')).rejects.toThrow('事项无效');expect(f.draftRestore).not.toHaveBeenCalled();
});
