export interface SupportTaskSummary {
  id: string; name: string; status: string; systemId?: string; matterId?: string; createdAt: number; finishedAt?: number;
}
export interface SupportContext {
  licenseReference?: string;
  deviceReference?: string;
  recentTasks?: SupportTaskSummary[];
}
export interface SupportReport {
  generatedAt: number;
  businessVersion: string;
  shellVersion: string;
  platform: string;
  arch: string;
  electronMajor: number;
  channel: 'stable' | 'internal';
  context: SupportContext;
  startup: { code?: string; at?: string };
  files: Array<{ name: string; bytes: number }>;
}
export interface SupportApi {
  inspect(): Promise<SupportReport>;
  exportPackage(): Promise<{ path: string; files: number; entries: number } | null>;
}
