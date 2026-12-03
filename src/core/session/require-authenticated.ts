import { AppError } from '../errors/app-error';
import type { SessionState } from './types';

/** A temporarily inconclusive read-only probe is not evidence that the user signed out. */
export function requireAuthenticatedSession(state: SessionState): void {
  if (state.status === 'authenticated') return;
  if (state.status === 'unverified' || state.status === 'logging-in' || state.status === 'expiring') {
    throw new AppError('REMOTE_REQUEST_FAILED', '暂时无法确认原系统登录状态，会话已保留，请稍后重试', { reason: 'SESSION_UNVERIFIED', retryable: true });
  }
  throw new AppError('SYSTEM_LOGIN_REQUIRED', '请先登录该业务系统', { reason: 'SESSION_LOGIN_REQUIRED', retryable: false });
}
