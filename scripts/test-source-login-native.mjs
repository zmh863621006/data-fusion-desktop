import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = await mkdtemp(join(resolve('.tmp'), 'source-login-native-'));
const entry = join(root, 'entry.cjs');
await build({ entryPoints: ['scripts/fixtures/source-login-native.ts'], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: entry });
const results = [];
for (const [major, executable] of [[44, require('electron')], [22, resolve('.tmp/win7-runtime/22.3.27/x64/electron.exe')]]) {
  await access(executable);
  const profile = await mkdtemp(join(tmpdir(), 'df-sso' + major + '-')), result = join(root, 'result-' + major + '.json');
  const environment = { ...process.env, DATA_FUSION_SSO_QA_PROFILE: profile, DATA_FUSION_SSO_QA_RESULT: result };
  delete environment.ELECTRON_RUN_AS_NODE;
  const child = spawn(executable, [entry], { env: environment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let diagnostic = '';
  child.stdout.on('data', chunk => { diagnostic += chunk; }); child.stderr.on('data', chunk => { diagnostic += chunk; });
  const watchdog = setTimeout(() => child.kill(), 50_000);
  const code = await new Promise((resolve, reject) => { child.once('exit', resolve); child.once('error', reject); });
  clearTimeout(watchdog); await writeFile(join(root, 'runtime-' + major + '.log'), diagnostic);
  const receipt = await readFile(result, 'utf8').then(JSON.parse, () => ({ passed: false, exitCode: code, diagnostic: diagnostic.slice(-2500) }));
  assert.equal(code, 0, JSON.stringify(receipt)); assert(receipt.passed); assert.equal(Number(receipt.electron.split('.')[0]), major);
  results.push(receipt); console.log(JSON.stringify({ major, passed: true, scenarios: 3 }));
}
await mkdir(root, { recursive: true });
await writeFile(join(root, 'verification.json'), JSON.stringify({ passed: true, actualWin7OperatingSystem: false, isolatedLocalServerOnly: true, results }, null, 2));
console.log(JSON.stringify({ passed: true, evidence: root }));
