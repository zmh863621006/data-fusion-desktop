import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SpecialEquipmentClient } from './client';
import { querySpecialEquipment } from './query';

vi.mock('electron', () => ({ session: {} }));

const date = '2026-12-01';
const city = '440300';
const context = { page: 1, pageSize: 200, filters: { startDate: date, endDate: date, city } };
const page = (rows: unknown[], total = rows.length) => Response.json({ code: 200, data: { rows, total } });
const unavailable = () => Response.json({ status: 500, success: false, data: null, message: 'private response text' });
const application = { businessId: 'private-application-id', applyType: '1', decisionTime: date, nameOfUser: '测试企业' };
const connect = (fetcher: (url: string, init: RequestInit) => Promise<Response>) => {
  const client = new SpecialEquipmentClient({ fetcher, minimumIntervalMs: 0 });
  client.acceptToken('private-fixture-token');
  return client;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('recovers a rejected daily list with one bounded retry of the same read', async () => {
  const fetcher = vi.fn(async (_url: string, _init: RequestInit) => fetcher.mock.calls.length === 1 ? unavailable() : page([]));
  const client = connect(fetcher);
  const result = client.applications(client.apiCredentials().revision, 'registration', date, city);
  await vi.advanceTimersByTimeAsync(600);
  expect(await result).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher.mock.calls[1]).toEqual([fetcher.mock.calls[0][0], expect.objectContaining({
    method: 'POST', body: JSON.stringify({ startDecisionTime: date, endDecisionTime: date, equLocateCityValue: city }),
  })]);
  expect(console.warn).toHaveBeenCalledExactlyOnceWith('特种设备接口响应异常', {
    operation: 'registration-list', reason: 'unsuccessful-response', httpStatus: 200,
    sourceStatus: '500', sourceCode: undefined, attempt: 1, maxAttempts: 2, retrying: true,
  });
});

it('retries a missing data envelope instead of treating it as an empty successful batch', async () => {
  const fetcher = vi.fn(async () => fetcher.mock.calls.length === 1 ? Response.json({ code: 200 }) : page([{ id: 'found' }]));
  const client = connect(fetcher);
  const result = client.applications(client.apiCredentials().revision, 'personnel', date, city);
  await vi.advanceTimersByTimeAsync(600);
  expect(await result).toEqual([{ id: 'found' }]);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(console.warn).toHaveBeenCalledWith('特种设备接口响应异常', expect.objectContaining({ reason: 'missing-data', operation: 'personnel-list' }));
});

it('retains a completed equipment page and only retries the failed second page', async () => {
  const equipment = Array.from({ length: 11 }, (_, index) => ({ id: 'equipment-' + index, certCode: 'certificate-' + index }));
  let secondPageAttempts = 0;
  const paths: string[] = [];
  const client = connect(async url => {
    const path = new URL(url).pathname.split('/semms/')[1]; paths.push(path);
    if (path === 'registerPreserve/queryMultipleTask/1/200') return page([application]);
    if (path === 'registerPreserveEqu/showEquInfo/1/10') return page(equipment.slice(0, 10), 11);
    if (path === 'registerPreserveEqu/showEquInfo/2/10') return ++secondPageAttempts === 1 ? unavailable() : page(equipment.slice(10), 11);
    if (path === 'registerDocumentAttachment/findAttachmentList') return Response.json({ code: 200, data: [] });
    throw Error('Unexpected source read');
  });
  const result = querySpecialEquipment(client, 'registration', context);
  await vi.advanceTimersByTimeAsync(600);
  expect(await result).toMatchObject({ total: 11 });
  expect(new Set((await result).rows.map(row => row.sourceRecordId)).size).toBe(11);
  expect(paths).toEqual(['registerPreserve/queryMultipleTask/1/200', 'registerPreserveEqu/showEquInfo/1/10',
    'registerPreserveEqu/showEquInfo/2/10', 'registerPreserveEqu/showEquInfo/2/10', 'registerDocumentAttachment/findAttachmentList']);
});

it('still fails after two invalid replies, with no partial result or further retry', async () => {
  const completedPage = Array.from({ length: 10 }, (_, index) => ({ id: 'equipment-' + index }));
  const fetcher = vi.fn(async (url: string) => url.includes('/queryMultipleTask/') ? page([application])
    : url.includes('/showEquInfo/1/10') ? page(completedPage, 11) : unavailable());
  const client = connect(fetcher);
  const checkpoint = { load: vi.fn(async () => null), save: vi.fn(async () => {}) };
  const failure = querySpecialEquipment(client, 'registration', { ...context, checkpoint }).catch(error => error);
  await vi.advanceTimersByTimeAsync(600);
  expect(await failure).toMatchObject({ code: 'REMOTE_REQUEST_FAILED',
    message: expect.stringContaining('自动重试后仍未成功'), details: { operation: 'equipment-list', attempt: 2, retrying: false } });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls.filter(([url]) => url.includes('/showEquInfo/2/10'))).toHaveLength(2);
  expect(checkpoint.save).not.toHaveBeenCalled();
  expect(client.apiCredentials().status).toBe('present');
});

it.each([
  [{ status: 200, code: 401, success: false }, 'SESSION_EXPIRED', 'expired'],
  [{ status: 403, code: 401, success: false }, 'SESSION_EXPIRED', 'expired'],
  [{ status: 200, code: 403, success: false }, 'REMOTE_REQUEST_FAILED', 'present'],
  [{ status: 400, success: false }, 'REMOTE_REQUEST_FAILED', 'present'],
  [{ status: 200, code: 429, success: false }, 'REMOTE_RATE_LIMITED', 'present'],
] as const)('does not retry an explicit source rejection %j', async (body, code, session) => {
  const fetcher = vi.fn(async () => Response.json(body));
  const client = connect(fetcher);
  const failure = client.applications(client.apiCredentials().revision, 'registration', date, city).catch(error => error);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(await failure).toMatchObject({ code });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(client.apiCredentials().status).toBe(session);
});

it.each([401, 403, 429])('does not retry HTTP %i', async status => {
  const fetcher = vi.fn(async () => new Response(null, { status }));
  const client = connect(fetcher);
  const failure = client.applications(client.apiCredentials().revision, 'registration', date, city).catch(error => error);
  await vi.advanceTimersByTimeAsync(120_000);
  expect((await failure).code).toBe(status === 401 ? 'SESSION_EXPIRED' : 'REMOTE_REQUEST_FAILED');
  expect(fetcher).toHaveBeenCalledOnce();
});

it('stops before the next source request when cancelled during retry delay', async () => {
  const fetcher = vi.fn(async () => unavailable());
  const client = connect(fetcher), controller = new AbortController();
  const failure = client.applications(client.apiCredentials().revision, 'registration', date, city, controller.signal).catch(error => error);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledOnce();
  controller.abort();
  await vi.advanceTimersByTimeAsync(600);
  expect(await failure).toMatchObject({ code: 'TASK_CANCELLED' });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('rejects a changed login session before retrying with another token', async () => {
  const fetcher = vi.fn(async () => unavailable());
  const client = connect(fetcher);
  const failure = client.applications(client.apiCredentials().revision, 'registration', date, city).catch(error => error);
  await vi.advanceTimersByTimeAsync(0);
  client.acceptToken('different-private-token');
  await vi.advanceTimersByTimeAsync(600);
  expect(await failure).toMatchObject({ code: 'SESSION_EXPIRED' });
  expect(fetcher).toHaveBeenCalledOnce();
});

it('does not expand retries to login probes or malformed page data', async () => {
  const fetcher = vi.fn(async () => Response.json({ status: 200, success: true }));
  const client = connect(fetcher);
  await expect(client.validateSession()).rejects.toMatchObject({ details: { retryable: false } });
  expect(fetcher).toHaveBeenCalledOnce();
  fetcher.mockImplementation(async () => Response.json({ status: 200, success: true, data: { rows: [null], total: 1 } }));
  await expect(client.applications(client.apiCredentials().revision, 'registration', date, city)).rejects.toThrow('列表格式异常');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('logs static operation and safe numeric status only, never the source message, identifiers or token', async () => {
  const fetcher = vi.fn(async () => Response.json({ success: false, code: 'private-source-code',
    message: 'private-fixture-token private-application-id', data: { secret: 'private-business-data' } }));
  const client = connect(fetcher);
  const failure = client.personnelDetails(client.apiCredentials().revision, { id: 'private-application-id' }).catch(error => error);
  await vi.advanceTimersByTimeAsync(600);
  expect(await failure).toMatchObject({ details: { operation: 'personnel-detail', sourceCode: undefined, attempt: 2 } });
  const warnings = JSON.stringify(vi.mocked(console.warn).mock.calls);
  expect(warnings).not.toContain('private-');
  expect(warnings).not.toContain('findApplicationById');
  expect(warnings).not.toContain('https://');
});
