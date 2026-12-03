import type { TaskHistoryQuery } from '../core/storage/platform-store';
import type { RuntimeTask } from '../core/tasks/engine';
import type { PractitionerNumberConfig } from '../core/config/practitioner-numbers';
import { contextBridge, ipcRenderer } from 'electron';
import type { QueryContext } from '../core/query/types';
import type { ReturnBatchInput, ReturnBatchCreated, ReturnBatchState } from '../core/query/return-batches';
import { IPC_CHANNELS } from '../core/ipc/channels';
import type { SourceTabsState } from '../core/session/source-tabs';
import type { SessionState } from '../core/session/types';
import type { HealthImportResult, HealthPublicityState } from '../core/tools/health-publicity/types';
import type { ExportResult } from '../core/export/types';
import type { GovernmentExportTarget } from '../core/export/government-target';
import type { AutomaticUpdateState } from '../core/updater/automatic';
import type { ComponentSummary } from '../core/plugins/components';
import type { PublicationPlatformId } from '../core/publication/platforms';
import type { HrssDashboardData } from '../core/hrss/dashboard';
import type { AppSettings } from '../core/settings/types';
import type { OneWindowState, OneWindowPlan, OneWindowBatch } from '../core/one-window/types';

const desktopApi = {
  maintenance: {
    state: (): Promise<import('../core/maintenance/types').LocalMaintenanceState> => ipcRenderer.invoke(IPC_CHANNELS.maintenanceState),
    backup: (): Promise<import('../core/maintenance/types').LocalMaintenanceState> => ipcRenderer.invoke(IPC_CHANNELS.maintenanceBackup),
    automatic: (enabled:boolean): Promise<import('../core/maintenance/types').LocalMaintenanceState> => ipcRenderer.invoke(IPC_CHANNELS.maintenanceAutomatic,enabled),
    exportBackup: (id:string): Promise<{path:string}|null> => ipcRenderer.invoke(IPC_CHANNELS.maintenanceExport,id),
    previewRestore: (): Promise<import('../core/maintenance/types').RestorePreview|null> => ipcRenderer.invoke(IPC_CHANNELS.maintenancePreviewRestore),
    restore: (id:string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.maintenanceRestore,id),
    archive: (days:number): Promise<{removedTasks:number;backupId:string}> => ipcRenderer.invoke(IPC_CHANNELS.maintenanceArchive,days),
  },
  support: {
    inspect: (): Promise<import('../core/diagnostics/support').SupportReport> => ipcRenderer.invoke(IPC_CHANNELS.supportInspect),
    exportPackage: (): Promise<{path:string;files:number;entries:number}|null> => ipcRenderer.invoke(IPC_CHANNELS.supportExport),
  },
  rentalIntake: {
    restoreDraft: (matterId:import('../core/rental-intake/types').RentalIntakeMatterId): Promise<import('../core/rental-intake/workflow-types').RentalIntakeDraft|null> => ipcRenderer.invoke(IPC_CHANNELS.rentalDraftRestore,matterId),
    saveDraft: (input:import('../core/rental-intake/workflow-types').RentalIntakeDraftInput): Promise<{savedAt:number;expiresAt:number}> => ipcRenderer.invoke(IPC_CHANNELS.rentalDraftSave,input),
    clearDraft: (matterId:import('../core/rental-intake/types').RentalIntakeMatterId): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.rentalDraftClear,matterId),
    importWord: (matterId: import('../core/rental-intake/types').RentalIntakeMatterId): Promise<import('../core/rental-intake/workflow-types').RentalImportPreview | null> => ipcRenderer.invoke(IPC_CHANNELS.rentalIntakeImport, matterId),
    create: (input: import('../core/rental-intake/workflow-types').RentalIntakeCreate): Promise<import('../core/rental-intake/workflow-types').RentalIntakeJob> => ipcRenderer.invoke(IPC_CHANNELS.rentalIntakeCreate, input),
    state: (matterId: import('../core/rental-intake/types').RentalIntakeMatterId, page = 1): Promise<import('../core/rental-intake/workflow-types').RentalIntakeState> => ipcRenderer.invoke(IPC_CHANNELS.rentalIntakeState, matterId, page),
    detail: (id: string): Promise<import('../core/rental-intake/workflow-types').RentalIntakeDetail> => ipcRenderer.invoke(IPC_CHANNELS.rentalIntakeDetail, id),
    cancel: (id: string): Promise<import('../core/rental-intake/workflow-types').RentalIntakeJob> => ipcRenderer.invoke(IPC_CHANNELS.rentalIntakeCancel, id),
    continue: (id: string): Promise<import('../core/rental-intake/workflow-types').RentalIntakeJob> => ipcRenderer.invoke(IPC_CHANNELS.rentalIntakeContinue, id),
    reconcile: (id: string): Promise<import('../core/rental-intake/workflow-types').RentalIntakeJob> => ipcRenderer.invoke(IPC_CHANNELS.rentalIntakeReconcile, id),
  },
  startup: {
    ready: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.rendererReady),
    failed: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.rendererFailed),
  },
  housingBinding: {
    importWorkbook: (): Promise<import('../core/housing-binding/types').HousingImportPreview | null> => ipcRenderer.invoke(IPC_CHANNELS.housingBindingImport),
    create: (input: import('../core/housing-binding/types').HousingBindingCreate): Promise<import('../core/housing-binding/types').HousingBindingJob> => ipcRenderer.invoke(IPC_CHANNELS.housingBindingCreate, input),
    state: (page = 1): Promise<import('../core/housing-binding/types').HousingBindingState> => ipcRenderer.invoke(IPC_CHANNELS.housingBindingState, page),
    detail: (id: string, page = 1): Promise<import('../core/housing-binding/types').HousingBindingDetail> => ipcRenderer.invoke(IPC_CHANNELS.housingBindingDetail, id, page),
    cancel: (id: string): Promise<import('../core/housing-binding/types').HousingBindingJob> => ipcRenderer.invoke(IPC_CHANNELS.housingBindingCancel, id),
    retry: (id: string): Promise<import('../core/housing-binding/types').HousingBindingJob> => ipcRenderer.invoke(IPC_CHANNELS.housingBindingRetry, id),
    template: (): Promise<{ fileName: string; directory: string }> => ipcRenderer.invoke(IPC_CHANNELS.housingBindingTemplate),
    openTemplateFolder: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.housingBindingTemplateFolder),
  },
  returnUploads: {
    state: (): Promise<import('../core/returns/upload-queue').ReturnUploadState> => ipcRenderer.invoke(IPC_CHANNELS.returnUploadState),
    retry: (includeHistory = false): Promise<import('../core/returns/upload-queue').ReturnUploadState> => ipcRenderer.invoke(IPC_CHANNELS.returnUploadRetry, includeHistory),
  },
  oneWindow: {
    state: (matterId: string, page = 1): Promise<OneWindowState> => ipcRenderer.invoke(IPC_CHANNELS.oneWindowState, matterId, page),
    savePlan: (matterId: string, plan: Pick<OneWindowPlan, 'schedule' | 'filters'>): Promise<OneWindowPlan> => ipcRenderer.invoke(IPC_CHANNELS.oneWindowSavePlan, matterId, plan),
    run: (matterId: string, filters: OneWindowPlan['filters']): Promise<RuntimeTask> => ipcRenderer.invoke(IPC_CHANNELS.oneWindowRun, matterId, filters),
    records: (matterId: string, query: { batchId?: string; keyword?: string; page?: number; pageSize?: number }): Promise<{ rows: Array<{ recordKey: string; data: Record<string, unknown> }>; total: number }> => ipcRenderer.invoke(IPC_CHANNELS.oneWindowRecords, matterId, query),
    retry: (taskId: string): Promise<OneWindowBatch> => ipcRenderer.invoke(IPC_CHANNELS.oneWindowRetry, taskId),
    openFolder: (taskId: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.oneWindowFolder, taskId),
  },
  hrss: {
    dashboard: (): Promise<HrssDashboardData> => ipcRenderer.invoke(IPC_CHANNELS.hrssDashboardGet),
    openDashboard: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.hrssDashboardOpen),
    closeDashboard: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.hrssDashboardClose),
  },
  windowAutoReturn: {
    state: (systemId: string): Promise<import('../core/hrss/auto-return').WindowAutoReturnState> => ipcRenderer.invoke(IPC_CHANNELS.windowAutoReturnState, systemId),
    save: (systemId: string, enabled: boolean): Promise<import('../core/hrss/auto-return').WindowAutoReturnState> => ipcRenderer.invoke(IPC_CHANNELS.windowAutoReturnSave, systemId, enabled),
  },
  windowWorkload: {
    access: (): Promise<{ scopeKey: string; allowExport: boolean }> => ipcRenderer.invoke(IPC_CHANNELS.windowWorkloadAccess),
    get: (filters: import('../core/hrss/window-workload').WindowWorkloadFilters): Promise<import('../main/window-workload-service').WindowWorkloadPreview> => ipcRenderer.invoke(IPC_CHANNELS.windowWorkloadGet, filters),
    open: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.windowWorkloadOpen),
    close: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.windowWorkloadClose),
    export: (filters: import('../core/hrss/window-workload').WindowWorkloadFilters): Promise<ExportResult | null> => ipcRenderer.invoke(IPC_CHANNELS.windowWorkloadExport, filters),
    openFolder: (path: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.windowWorkloadFolder, path),
  },
  publications: {
    open: (platformId: PublicationPlatformId): Promise<SourceTabsState> => ipcRenderer.invoke(IPC_CHANNELS.publicationOpen, platformId),
  },
  practitionerNumbers: {
    get: (year: number): Promise<PractitionerNumberConfig[]> => ipcRenderer.invoke(IPC_CHANNELS.practitionerNumbersGet, year),
    save: (config: PractitionerNumberConfig): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.practitionerNumbersSave, config),
  },
  license: {
    status: () => ipcRenderer.invoke(IPC_CHANNELS.licenseStatus),
    activate: (key: string) => ipcRenderer.invoke(IPC_CHANNELS.licenseActivate, key),
    importFile: () => ipcRenderer.invoke(IPC_CHANNELS.licenseImport),
    deactivate: () => ipcRenderer.invoke(IPC_CHANNELS.licenseDeactivate),
    refresh: () => ipcRenderer.invoke(IPC_CHANNELS.licenseRefresh),
    copyIdentifier: (kind: 'license' | 'device') => ipcRenderer.invoke(IPC_CHANNELS.licenseCopyIdentifier, kind) as Promise<void>,
  },
  backend: { status: (): Promise<{ origin: string; connected: boolean; insecure: boolean }> => ipcRenderer.invoke(IPC_CHANNELS.backendStatus) },
  healthTool: {
    state: (): Promise<HealthPublicityState> => ipcRenderer.invoke(IPC_CHANNELS.healthToolState),
    importFiles: (): Promise<HealthImportResult | null> => ipcRenderer.invoke(IPC_CHANNELS.healthToolImport),
    update: (id: string, data: Record<string, string>): Promise<HealthPublicityState> => ipcRenderer.invoke(IPC_CHANNELS.healthToolUpdate, id, data),
    settings: (code: string): Promise<HealthPublicityState> => ipcRenderer.invoke(IPC_CHANNELS.healthToolSettings, code),
    remove: (id: string): Promise<HealthPublicityState> => ipcRenderer.invoke(IPC_CHANNELS.healthToolRemove, id),
    export: (ids: string[]): Promise<ExportResult | null> => ipcRenderer.invoke(IPC_CHANNELS.healthToolExport, ids),
  },
  exports: { openFolder: (path: string): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.exportsOpenFolder, path) },
  modules: { list: () => ipcRenderer.invoke(IPC_CHANNELS.modulesList) },
  components: { list: (): Promise<ComponentSummary[]> => ipcRenderer.invoke(IPC_CHANNELS.componentsList) },
  tasks: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.tasksList),
    page: (query: TaskHistoryQuery): Promise<{ rows: RuntimeTask[]; total: number }> => ipcRenderer.invoke(IPC_CHANNELS.tasksPage, query),
    cancel: (id: string) => ipcRenderer.invoke(IPC_CHANNELS.taskCancel, id),
    resume: (id:string):Promise<{taskId:string}> => ipcRenderer.invoke(IPC_CHANNELS.taskResume,id),
    output: (id: string, page = 1, pageSize = 100, keyword?: string) => ipcRenderer.invoke(IPC_CHANNELS.taskOutput, id, page, pageSize, keyword),
    exportOutput: (id: string, keyword?: string, target?: GovernmentExportTarget): Promise<ExportResult | null> => ipcRenderer.invoke(IPC_CHANNELS.taskOutputExport, id, keyword, target),
  },
  records: {
    onChanged: (listener: (scope: { systemId: string; matterId: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, scope: { systemId: string; matterId: string }) => listener(scope);
      ipcRenderer.on(IPC_CHANNELS.recordsChanged, handler);
      return () => { ipcRenderer.removeListener(IPC_CHANNELS.recordsChanged, handler); };
    },
    list: (query?: Record<string, unknown>) => ipcRenderer.invoke(IPC_CHANNELS.recordsList, query),
    versions: (systemId: string, matterId: string, recordKey: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.recordVersions, systemId, matterId, recordKey),
    update: (systemId: string, matterId: string, recordKey: string, data: Record<string, unknown>) =>
      ipcRenderer.invoke(IPC_CHANNELS.recordUpdate, systemId, matterId, recordKey, data),
    export: (query: Record<string, unknown>, format: 'xlsx' | 'csv' | 'json', target?: GovernmentExportTarget): Promise<ExportResult | null> =>
      ipcRenderer.invoke(IPC_CHANNELS.recordsExport, query, format, target),
  },
  settings: {
    get: (): Promise<AppSettings> => ipcRenderer.invoke(IPC_CHANNELS.settingsGet),
    update: (patch: Partial<Omit<AppSettings, 'locale'>>): Promise<AppSettings> => ipcRenderer.invoke(IPC_CHANNELS.settingsUpdate, patch),
  },
  credentials: {
    status: (systemId: string) => ipcRenderer.invoke(IPC_CHANNELS.credentialsStatus, systemId),
    save: (systemId: string, account: string, password: string) => ipcRenderer.invoke(IPC_CHANNELS.credentialsSave, systemId, account, password),
  },
  audit: { list: () => ipcRenderer.invoke(IPC_CHANNELS.auditList) },
  diagnostics: {
    list: (query?: { limit?: number; level?: 'info' | 'warn' | 'error' | 'all'; keyword?: string }) =>
      ipcRenderer.invoke(IPC_CHANNELS.diagnosticsList, query),
    openFolder: () => ipcRenderer.invoke(IPC_CHANNELS.diagnosticsOpenFolder),
    export: () => ipcRenderer.invoke(IPC_CHANNELS.diagnosticsExport),
    report: (level: 'info' | 'warn' | 'error', source: string, message: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.diagnosticsReport, level, source, message),
  },
  updates: {
    check: () => ipcRenderer.invoke(IPC_CHANNELS.updatesCheck),
    install: () => ipcRenderer.invoke(IPC_CHANNELS.updatesInstall),
    state: (): Promise<AutomaticUpdateState> => ipcRenderer.invoke(IPC_CHANNELS.updatesState),
    download: (): Promise<AutomaticUpdateState> => ipcRenderer.invoke(IPC_CHANNELS.updatesDownload),
    onChanged: (listener: (state: AutomaticUpdateState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: AutomaticUpdateState) => listener(state);
      ipcRenderer.on(IPC_CHANNELS.updatesChanged, handler);
      return () => { ipcRenderer.removeListener(IPC_CHANNELS.updatesChanged, handler); };
    },
  },
  systems: {
    setSidebarCollapsed: (collapsed:boolean):Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.sidebarCollapsed,collapsed),
    tabs: (): Promise<SourceTabsState> => ipcRenderer.invoke(IPC_CHANNELS.systemTabs),
    activateTab: (systemId: string | null): Promise<SourceTabsState> => ipcRenderer.invoke(IPC_CHANNELS.systemTabActivate, systemId),
    onTabsChanged: (listener: (state: SourceTabsState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: SourceTabsState) => listener(state);
      ipcRenderer.on(IPC_CHANNELS.systemTabsChanged, handler);
      return () => { ipcRenderer.removeListener(IPC_CHANNELS.systemTabsChanged, handler); };
    },
    list: () => ipcRenderer.invoke(IPC_CHANNELS.systemsList),
    session: (systemId: string, force = false) => ipcRenderer.invoke(IPC_CHANNELS.systemSession, systemId, force),
    onSessionChanged: (listener: (state: SessionState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: SessionState) => listener(state);
      ipcRenderer.on(IPC_CHANNELS.systemSessionChanged, handler);
      return () => { ipcRenderer.removeListener(IPC_CHANNELS.systemSessionChanged, handler); };
    },
    login: (systemId: string) => ipcRenderer.invoke(IPC_CHANNELS.systemLogin, systemId),
    closeLogin: (systemId: string) => ipcRenderer.invoke(IPC_CHANNELS.systemLoginClose, systemId),
    reloadLogin: (systemId: string) => ipcRenderer.invoke(IPC_CHANNELS.systemLoginReload, systemId),
    backLogin: (systemId: string) => ipcRenderer.invoke(IPC_CHANNELS.systemLoginBack, systemId),
    logout: (systemId: string) => ipcRenderer.invoke(IPC_CHANNELS.systemLogout, systemId),
  },
  matters: {
    list: (systemId: string) => ipcRenderer.invoke(IPC_CHANNELS.mattersList, systemId),
    query: (systemId: string, matterId: string, context: QueryContext) =>
      ipcRenderer.invoke(IPC_CHANNELS.matterQuery, systemId, matterId, context),
    run: (systemId: string, matterId: string, context: QueryContext) => ipcRenderer.invoke(IPC_CHANNELS.matterRun, systemId, matterId, context),
    runBatch: (systemId: string, input: ReturnBatchInput): Promise<ReturnBatchCreated> => ipcRenderer.invoke(IPC_CHANNELS.matterRunBatch, systemId, input),
  },
  returnBatches: {
    get: (systemId: string, batchId: string): Promise<ReturnBatchState> => ipcRenderer.invoke(IPC_CHANNELS.returnBatchGet, systemId, batchId),
    cancelPending: (systemId: string, batchId: string): Promise<{cancelled:number}> => ipcRenderer.invoke(IPC_CHANNELS.returnBatchCancelPending, systemId, batchId),
    retryFailed: (systemId: string, batchId: string): Promise<ReturnBatchCreated> => ipcRenderer.invoke(IPC_CHANNELS.returnBatchRetryFailed, systemId, batchId),
  },
  sync: {
    preview: (systemId: string, matterId: string, rows: Record<string, unknown>[]) =>
      ipcRenderer.invoke(IPC_CHANNELS.syncPreview, systemId, matterId, rows),
    commit: (previewId: string) => ipcRenderer.invoke(IPC_CHANNELS.syncCommit, previewId),
  },
};

contextBridge.exposeInMainWorld('desktopApi', desktopApi);

export type DesktopApi = typeof desktopApi;
