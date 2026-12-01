import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import { app, BrowserWindow, session, webContents } from 'electron';
import { LoginTabController, type SourcePage } from '../../src/main/login-tab';

// Local synthetic SSO only: never read a real profile, account, certificate or source endpoint.
const profile = process.env.DATA_FUSION_SSO_QA_PROFILE!;
const output = process.env.DATA_FUSION_SSO_QA_RESULT!;
assert(profile && output);
app.setPath('userData', profile);
app.commandLine.appendSwitch('user-data-dir', profile);
let blockedExternal = 0;
app.on('session-created', browser => browser.webRequest.onBeforeRequest((details, callback) => {
  const url = new URL(details.url);
  const external = /^https?:$/.test(url.protocol) && url.hostname !== '127.0.0.1';
  if (external) blockedExternal++;
  callback({ cancel: external });
}));
const home = '/dsxk/framework/ums/main.jsp';
const requests: Array<{ path: string; method: string }> = [];
let postVerified = false;
let casVerified = false;
const server = createServer(async (request, response) => {
  const url = new URL(request.url!, 'http://127.0.0.1');
  requests.push({ path: url.pathname, method: request.method! });
  const reply = (body: string) => { response.setHeader('content-type', 'text/html; charset=utf-8'); response.end(body); };
  if (url.pathname === '/form-start') {
    response.setHeader('set-cookie', 'anonymous=fixture; Path=/');
    return reply('<form id="login" method="POST" target="_blank" action="/authorize"><input name="client_id" value="qa-client"><input name="code" value="qa-code+一次性"></form><script>setTimeout(()=>document.getElementById("login").submit(),250)</script>');
  }
  if (url.pathname === '/authorize') {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    postVerified = request.method === 'POST' && body.get('client_id') === 'qa-client' && body.get('code') === 'qa-code+一次性'
      && /anonymous=fixture/.test(request.headers.cookie ?? '') && /\/form-start$/.test(request.headers.referer ?? '')
      && request.headers['content-type']?.startsWith('application/x-www-form-urlencoded') === true;
    return reply(postVerified ? 'POST_AUTH_OK' : '{"status":"-1","message":"服务器内部错误"}');
  }
  if (url.pathname === '/sso/login') {
    response.writeHead(302, { location: home + '?ticket=fixture-once' }); response.end(); return;
  }
  if (url.pathname === home) {
    if (!url.searchParams.has('ticket')) {
      response.writeHead(302, { 'set-cookie': 'JSESSIONDSXK=fixture-business; Path=/', location: '/sso/login?service=' + encodeURIComponent(home) });
      response.end(); return;
    }
    casVerified = /JSESSIONDSXK=fixture-business/.test(request.headers.cookie ?? '');
    return reply(casVerified ? 'CAS_AUTH_OK'
      : 'TicketValidationException: Ticket fixture does not match supplied service. main.jsp;JSESSIONIDSSX=fixture');
  }
  response.writeHead(404); response.end();
});
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(read: () => Promise<boolean> | boolean, label: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) { if (await read()) return; await sleep(50); }
  throw new Error('Native SSO timed out: ' + label);
}
async function run() {
  await app.whenReady();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  const window = new BrowserWindow({ show: false, width: 1100, height: 800 });
  const controller = new LoginTabController();
  const sources = new Map<string, Electron.WebContents>();
  const open = (page: SourcePage) => {
    const previous = new Set(webContents.getAllWebContents().map(contents => contents.id));
    controller.open(window, page);
    const created = webContents.getAllWebContents().filter(contents => !previous.has(contents.id));
    assert.equal(created.length, 1); sources.set(page.id, created[0]);
  };
  function source(id: string, path: string): SourcePage {
    return { id, name: id, loginPage: {
      url: origin + path, allowedOrigin: origin, partition: 'sso-native-' + id,
      onLoginPageChange() {},
      authentication: { isLoginPage: url => new URL(url).pathname === '/sso/login', setLoading() {},
        errorMessage: (_url, body) => body.includes('TicketValidationException') ? 'CAS 回调地址不一致，请从入口重试' : undefined },
    } };
  }
  const direct = source('old-direct-cas', '/sso/login?service=' + encodeURIComponent(home));
  open(direct);
  await waitFor(() => Boolean(controller.state().tabs[0].error?.includes('回调地址不一致')), 'reproduce CAS mismatch without business cookie');
  assert.equal(casVerified, false);
  controller.close(direct.id);
  open(source('business-first-cas', home));
  await waitFor(() => casVerified && !sources.get('business-first-cas')!.isLoading(), 'business-first CAS');
  assert(controller.state().tabs.every(tab => !tab.error)); controller.close('business-first-cas');
  open(source('target-blank-post', '/form-start'));
  await waitFor(() => postVerified && !sources.get('target-blank-post')!.isLoading(), 'target blank POST/referrer/cookie');
  assert(postVerified); assert.equal(blockedExternal, 0);
  const result = { passed: true, electron: process.versions.electron, chromium: process.versions.chrome,
    originalCasMismatchReproduced: true, businessFirstCookieCasPassed: true, targetBlankPostPassed: true,
    postCookieAndReferrerPreserved: true, blockedExternal, sourceBusinessCalls: 0, realProfileUsed: false, requests };
  await writeFile(output, JSON.stringify(result, null, 2));
  controller.close(); window.destroy();
  await new Promise<void>(resolve => server.close(() => resolve()));
  app.exit(0);
}
setTimeout(() => { console.error('Native SSO watchdog expired'); app.exit(3); }, 40_000).unref();
void run().catch(async error => { await writeFile(output, JSON.stringify({ passed: false, error: error.message })); app.exit(2); });
