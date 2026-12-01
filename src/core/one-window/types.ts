import type { OneWindowSchedule } from './scheduler';

export type OneWindowDeliveryMode = 'records' | 'workbook';

export interface OneWindowRecordUploadState {
  state: 'pending' | 'completed' | 'blocked';
  lastError?: string;
  completedAt?: number;
}

export interface OneWindowFilters {
  dateType: 'all' | 'received' | 'finished';
  startDate: string;
  endDate: string;
  state: string;
}

export interface OneWindowPlan {
  matterId: string;
  schedule: OneWindowSchedule;
  filters: OneWindowFilters;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastSuccessAt?: number | null;
  lastSuccessDate?: string | null;
  effectiveFilters?: OneWindowFilters;
}

export interface OneWindowBatch {
  taskId: string;
  matterId: string;
  createdAt: number;
  total: number;
  partialCount: number;
  fileName: string;
  filePath: string;
  uploadStatus: 'pending' | 'uploading' | 'uploaded' | 'failed' | 'paused' | 'no-data';
  uploadError: string | null;
  uploadedAt: number | null;
  objectKey: string | null;
  queryFilters?: OneWindowFilters;
}

export interface OneWindowState {
  deliveryMode: OneWindowDeliveryMode;
  plan: OneWindowPlan;
  running: boolean;
  batches: OneWindowBatch[];
  batchTotal: number;
  sessionStatus: string;
}
