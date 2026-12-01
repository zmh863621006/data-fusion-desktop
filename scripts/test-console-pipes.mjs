import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';

const root=resolve('.tmp/console-pipes-verification');await mkdir(root,{recursive:true});
const output=await mkdtemp(join(root,'run-')),fixture=join(output,'console-pipes.cjs');
await build({entryPoints:['scripts/fixtures/console-pipes-smoke.ts'],bundle:true,platform:'node',format:'cjs',external:['electron'],outfile:fixture});
const require=createRequire(import.meta.url),results=[];
for(const [name,runtime]of [['modern',require('electron')],['legacy',resolve('.tmp/win7-runtime/22.3.27/x64/electron.exe')]]){
  const profile=join(output,name);await mkdir(profile);
  const env={...process.env,DATA_FUSION_PIPE_TEST_PROFILE:profile};delete env.ELECTRON_RUN_AS_NODE;
  const child=spawn(runtime,[fixture,`--user-data-dir=${profile}`],{windowsHide:true,stdio:['ignore','pipe','pipe'],env});
  let ready='',disconnected=false;
  child.stderr.resume();
  child.stdout.on('data',data=>{
    ready=(ready+data.toString()).slice(-2048);
    if(!disconnected&&ready.includes('PIPE_TEST_READY')){
      disconnected=true;child.stdout.destroy();child.stderr.destroy();
    }
  });
  const timeout=setTimeout(()=>child.kill(),15_000);
  let code;try{code=await new Promise((done,fail)=>{child.once('error',fail);child.once('close',done);});}finally{clearTimeout(timeout);}
  assert(disconnected,`${name}: fixture did not become ready`);assert.equal(code,0,`${name}: closed pipes must not stop the main process`);
  const result=JSON.parse(await readFile(join(profile,'result.json'),'utf8'));
  assert.deepEqual(result.pipeErrors.map(e=>e.stream).sort(),['stderr','stdout']);
  assert(result.pipeErrors.every(e=>e.code==='EPIPE'));assert(result.survived);
  for(const message of ['fixture warning after launcher disconnect','fixture info after launcher disconnect','fixture second warning is still saved','fixture diagnostic survives closed console'])assert(result.fileLogMessages.includes(message));
  results.push({name,electron:result.electron,closedPipes:result.pipeErrors.length,fileLoggingPreserved:true});
}
await writeFile(join(output,'verification.json'),JSON.stringify({passed:true,results},null,2));
console.log(JSON.stringify({passed:true,results,output}));
