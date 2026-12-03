export const WINDOW_AUTO_RETURN_SYSTEMS = ['guangdong-hrss', 'shenzhen-integrated-services'] as const;
export type WindowAutoReturnSystem = typeof WINDOW_AUTO_RETURN_SYSTEMS[number];
export interface WindowAutoReturnState {
  systemId: string;
  enabled: boolean;
  running: boolean;
  status: 'off' | 'waiting-login' | 'starting' | 'running' | 'completed' | 'attention';
  lastStartedAt: number | null;
  lastBatchId: string | null;
  lastError: string | null;
  eligibleMatterCount: number;
  unavailableMatterCount: number;
  canEnable: boolean;
  taskCounts: { queued: number; running: number; paused: number; completed: number; failed: number; cancelled: number; total: number };
  processedRecords: number;
  incompleteMatterCount?: number;
  /** A registered automatic batch has already consumed this system's Shanghai calendar day. */
  todayAlreadyStarted?: boolean;
  currentMatterName?: string;
  lastMessage?: string;
}
export function windowAutoReturnSystem(value: unknown): WindowAutoReturnSystem {
  if (!WINDOW_AUTO_RETURN_SYSTEMS.includes(value as WindowAutoReturnSystem)) throw new Error('窗口业务系统无效');
  return value as WindowAutoReturnSystem;
}
export function windowAutoReturnDates(now = Date.now()) {
  const today = new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
  return { startDate: today.slice(0, 4) + '-01-01', endDate: today };
}
