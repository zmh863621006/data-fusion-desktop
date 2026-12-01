import { build } from 'esbuild';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';

// Isolated full-app renderer; no production runtime, credentials or business API.
const root = resolve('.tmp/operations-ui');
await mkdir(root, { recursive: true });
const output = await mkdtemp(join(root, 'run-'));
await build({ entryPoints: ['scripts/fixtures/operations-ui.tsx'], bundle: true, outfile: join(output, 'renderer.js'), platform: 'browser', format: 'iife', jsx: 'automatic', loader: { '.png': 'dataurl', '.svg': 'dataurl' }, define: { 'process.env.NODE_ENV': '"test"', 'import.meta.env.DEV': 'false' } });
await writeFile(join(output, 'index.html'), '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
const require = createRequire(import.meta.url), environment = { ...process.env, DATA_FUSION_OPERATIONS_UI_RUN: output };
delete environment.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), [resolve('scripts/fixtures/operations-ui-main.cjs')], { windowsHide: true, env: environment, stdio: ['ignore', 'inherit', 'inherit'] });
const timeout = setTimeout(() => child.kill(), 120_000);
const exitCode = await new Promise((done, reject) => { child.once('error', reject); child.once('close', code => done(code ?? 1)); });
clearTimeout(timeout); console.log(JSON.stringify({ output, exitCode })); process.exitCode = exitCode;
