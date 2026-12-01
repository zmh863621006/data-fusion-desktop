import type { RentalIntakeData, RentalIntakeIssue, RentalIntakeMatterId } from './types';

export interface RentalImportPreview {
  importId: string; fileName: string; data: RentalIntakeData; issues: RentalIntakeIssue[]; warnings: string[];
}
export type RentalIntakePhase = 'queued' | 'running' | 'waiting-login' | 'needs-materials' | 'needs-review'
  | 'accepted' | 'failed' | 'cancelled' | 'interrupted' | 'unknown';
export interface RentalIntakeCreate {
  matterId: RentalIntakeMatterId; importId: string; data: RentalIntakeData;
  applicantSide: 'landlord' | 'tenant'; applicantIndex: number;
  baseExtra: Record<string, string>; materialsConfirmed: boolean;
}
export interface RentalIntakeJob {
  id: string; matterId: RentalIntakeMatterId; fileName: string; applicant: string; address: string;
  phase: RentalIntakePhase; receiveNumber: string | null; error: string | null; createdAt: number; updatedAt: number;
}
export interface RentalIntakeStep { key: string; label: string; state: 'pending' | 'running' | 'done' | 'failed'; message: string }
export interface RentalIntakeDetail { job: RentalIntakeJob; steps: RentalIntakeStep[]; data: RentalIntakeData }
export interface RentalIntakeState { jobs: RentalIntakeJob[]; total: number }
export interface RentalIntakeApi {
  importWord(matterId: RentalIntakeMatterId): Promise<RentalImportPreview | null>;
  create(input: RentalIntakeCreate): Promise<RentalIntakeJob>;
  state(matterId: RentalIntakeMatterId, page?: number): Promise<RentalIntakeState>;
  detail(id: string): Promise<RentalIntakeDetail>;
  cancel(id: string): Promise<RentalIntakeJob>;
  continue(id: string): Promise<RentalIntakeJob>;
  reconcile(id: string): Promise<RentalIntakeJob>;
}
