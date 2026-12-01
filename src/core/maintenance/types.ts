export interface LocalBackupEntry { id: string; createdAt: number; bytes: number; version: string; }
export interface LocalMaintenanceState {
  automatic: boolean;
  backups: LocalBackupEntry[];
  lastError?: string;
  databaseBytes: number;
  exportBytes: number;
  updateBytes: number;
  freeBytes: number | null;
  lowSpace: boolean;
  pendingUploads: number;
  unresolvedAutomation: number;
}
export interface RestorePreview { id: string; createdAt: number; version: string; records: number; tasks: number; exports: number; }
export interface MaintenanceApi {
  state(): Promise<LocalMaintenanceState>;
  backup(): Promise<LocalMaintenanceState>;
  automatic(enabled: boolean): Promise<LocalMaintenanceState>;
  exportBackup(id: string): Promise<{path:string}|null>;
  previewRestore(): Promise<RestorePreview|null>;
  restore(id: string): Promise<void>;
  archive(days: number): Promise<{removedTasks:number;backupId:string}>;
}
