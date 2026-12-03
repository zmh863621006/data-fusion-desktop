import { expect, it } from 'vitest';
import { requireAuthenticatedSession } from './require-authenticated';

it('keeps inconclusive checks distinct from confirmed sign-out', () => {
  expect(() => requireAuthenticatedSession({ systemId: 'fixture', status: 'authenticated' })).not.toThrow();
  for (const status of ['unverified', 'logging-in', 'expiring'] as const) {
    try { requireAuthenticatedSession({ systemId: 'fixture', status }); throw Error('expected error'); }
    catch (error) { expect(error).toMatchObject({ code: 'REMOTE_REQUEST_FAILED', details: { reason: 'SESSION_UNVERIFIED', retryable: true } }); }
  }
  for (const status of ['logged-out', 'expired'] as const) {
    expect(() => requireAuthenticatedSession({ systemId: 'fixture', status })).toThrow('请先登录');
  }
});
