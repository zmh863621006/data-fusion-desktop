import { EventEmitter } from 'node:events';
import { beforeEach, expect, it, vi } from 'vitest';
import type { App, Session } from 'electron';

const electron = vi.hoisted(() => ({ app: { userAgentFallback: '', on: vi.fn() }, session: { defaultSession: {}, fromPartition: vi.fn() } }));
vi.mock('electron', () => electron);
import { installBrowserUserAgentPolicy, prepareBrowserSessionUserAgent, prepareBusinessBrowserSessions } from './browser-user-agent';

const ua = (platform = 'Windows NT 10.0; Win64; x64', chrome = '152.0.7977.78', product = '数据融合助手/1.1.21', electronVersion = '44.3.0') =>
  `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) ${product} Chrome/${chrome} Electron/${electronVersion} Safari/537.36`;
const standard = (platform = 'Windows NT 10.0; Win64; x64', chrome = '152.0.7977.78') =>
  `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
function browser(initial = ua()) {
  let current = initial;
  return {
    getUserAgent: vi.fn(() => current), setUserAgent: vi.fn((next: string) => { current = next; }),
    cookies: { get: vi.fn(), remove: vi.fn(), set: vi.fn() }, clearStorageData: vi.fn(), clearCache: vi.fn(),
    setProxy: vi.fn(), setCertificateVerifyProc: vi.fn(),
  };
}
function untouched(value: ReturnType<typeof browser>) {
  for (const method of [value.cookies.get, value.cookies.remove, value.cookies.set, value.clearStorageData,
    value.clearCache, value.setProxy, value.setCertificateVerifyProc]) expect(method).not.toHaveBeenCalled();
}
beforeEach(() => vi.clearAllMocks());

it.each([
  ['Windows NT 10.0; Win64; x64', '152.0.7977.78', '44.3.0', '数据融合助手/1.1.21'],
  ['Windows NT 6.1; Win64; x64', '108.0.5359.215', '22.3.27', 'DataFusion/1.1.14'],
  ['X11; Linux aarch64', '152.0.7977.78', '44.3.0', 'HuizhouDataFusion/1.2.2'],
])('keeps the real browser and platform %s without branding or Electron', (platform, chrome, electronVersion, product) => {
  const value = browser(ua(platform, chrome, product, electronVersion));
  prepareBrowserSessionUserAgent(value);
  expect(value.setUserAgent).toHaveBeenCalledExactlyOnceWith(standard(platform, chrome));
  expect(value.getUserAgent()).not.toMatch(/DataFusion|数据融合|Electron/i);
  untouched(value);
});

it('normalizes app fallback before any session is created and handles every future partition', () => {
  const application = Object.assign(new EventEmitter(), { userAgentFallback: ua() });
  installBrowserUserAgentPolicy(application as unknown as App);
  expect(application.userAgentFallback).toBe(standard());
  expect(application.listenerCount('session-created')).toBe(1);
  const future = [browser(), browser(ua(undefined, undefined, 'DataFusion/1.1.18')), browser(ua(undefined, undefined, 'CustomAutomation/2.0.0'))];
  for (const value of future) application.emit('session-created', value);
  for (const value of future) { expect(value.setUserAgent).toHaveBeenCalledExactlyOnceWith(standard()); untouched(value); }
});

it('prepares sessions already owned by the startup shell including default, business and publication partitions', () => {
  const currentDefault = browser(), equipment = browser(), publication = browser(), sso = browser();
  electron.session.defaultSession = currentDefault;
  const partitions = new Map([['persist:guangdong-special-equipment', equipment], ['persist:publication-nanshan', publication], ['persist:new-system-sso', sso]]);
  electron.session.fromPartition.mockImplementation((name: string) => {
    const result = partitions.get(name); if (!result) throw new Error('Unexpected source partition'); return result as unknown as Session;
  });
  prepareBusinessBrowserSessions(['persist:guangdong-special-equipment', 'persist:publication-nanshan', 'persist:new-system-sso', 'persist:guangdong-special-equipment']);
  expect(electron.session.fromPartition.mock.calls.map(([name]) => name)).toEqual([...partitions.keys()]);
  for (const value of [currentDefault, equipment, publication, sso]) { expect(value.setUserAgent).toHaveBeenCalledExactlyOnceWith(standard()); untouched(value); }
});

it('installs only one future-session listener while rechecking a replaced fallback', () => {
  const application = Object.assign(new EventEmitter(), { userAgentFallback: ua() });
  installBrowserUserAgentPolicy(application as unknown as App);
  application.userAgentFallback = ua(undefined, undefined, 'DataFusion/1.1.20');
  installBrowserUserAgentPolicy(application as unknown as App);
  expect(application.listenerCount('session-created')).toBe(1); expect(application.userAgentFallback).toBe(standard());
  const value = browser(); application.emit('session-created', value);
  expect(value.setUserAgent).toHaveBeenCalledOnce(); untouched(value);
});

it('uses the actual Electron app fallback when no application argument is supplied', () => {
  electron.app.userAgentFallback = ua();
  installBrowserUserAgentPolicy();
  expect(electron.app.userAgentFallback).toBe(standard());
  expect(electron.app.on).toHaveBeenCalledExactlyOnceWith('session-created', expect.any(Function));
});
