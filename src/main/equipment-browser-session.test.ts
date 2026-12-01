import { beforeEach, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ session: { fromPartition: vi.fn() } }));
import { session } from 'electron';
import { prepareEquipmentBrowserSession } from './equipment-browser-session';

beforeEach(() => vi.clearAllMocks());

it.each([
  ['Windows NT 10.0; Win64; x64', '1.1.19', '152.0.7977.78', '44.3.0'],
  ['Windows NT 6.1; Win64; x64', '1.1.14', '108.0.5359.215', '22.3.27'],
  ['X11; Linux aarch64', '1.1.14', '152.0.7977.78', '44.3.0'],
])('prepares only the equipment partition while retaining %s and the real runtime versions', async (platform, version, chrome, electron) => {
  const ua = `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) 数据融合助手/${version} Chrome/${chrome} Electron/${electron} Safari/537.36`;
  const browser = { getUserAgent: () => ua, setUserAgent: vi.fn(), clearStorageData: vi.fn(), setProxy: vi.fn(),
    cookies: { get: vi.fn(), remove: vi.fn() }, setCertificateVerifyProc: vi.fn() };
  vi.mocked(session.fromPartition).mockReturnValue(browser as unknown as ReturnType<typeof session.fromPartition>);
  await prepareEquipmentBrowserSession();
  expect(session.fromPartition).toHaveBeenCalledExactlyOnceWith('persist:guangdong-special-equipment');
  expect(browser.setUserAgent).toHaveBeenCalledExactlyOnceWith(ua.replace('数据融合助手/', 'DataFusion/'));
  expect(browser.cookies.get).not.toHaveBeenCalled(); expect(browser.cookies.remove).not.toHaveBeenCalled();
  expect(browser.clearStorageData).not.toHaveBeenCalled(); expect(browser.setProxy).not.toHaveBeenCalled();
  expect(browser.setCertificateVerifyProc).not.toHaveBeenCalled();
});

it('preserves an ASCII source UA and is safe to prepare repeatedly', async () => {
  let ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) DataFusion/1.1.19 Chrome/152.0.7977.78 Electron/44.3.0 Safari/537.36';
  const initial = ua;
  const browser = { getUserAgent: () => ua, setUserAgent: vi.fn((value: string) => { ua = value; }) };
  vi.mocked(session.fromPartition).mockReturnValue(browser as unknown as ReturnType<typeof session.fromPartition>);
  await prepareEquipmentBrowserSession(); await prepareEquipmentBrowserSession();
  expect(ua).toBe(initial); expect(browser.setUserAgent.mock.calls).toEqual([[initial], [initial]]);
});
