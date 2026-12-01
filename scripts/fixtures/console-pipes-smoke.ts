import { app } from 'electron';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { installConsolePipeProtection } from '../../src/main/console-pipes';
import { OperationalLogService } from '../../src/main/operational-log';

const directory=process.env.DATA_FUSION_PIPE_TEST_PROFILE;
if(!directory)app.exit(1);
installConsolePipeProtection();
const pipeErrors:Array<{stream:string;code:string|undefined}>=[];
process.stdout.on('error',(error:NodeJS.ErrnoException)=>pipeErrors.push({stream:'stdout',code:error.code}));
process.stderr.on('error',(error:NodeJS.ErrnoException)=>pipeErrors.push({stream:'stderr',code:error.code}));
app.disableHardwareAcceleration();
app.on('window-all-closed',()=>{});
const log=new OperationalLogService();
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
void (async()=>{
  await app.whenReady();
  log.initialize(directory!,'0.0.0');log.installConsoleCapture();
  process.stdout.write('PIPE_TEST_READY\n');
  await delay(500);
  console.warn('fixture warning after launcher disconnect');
  console.info('fixture info after launcher disconnect');
  await delay(250);
  console.warn('fixture second warning is still saved');
  console.error('fixture diagnostic survives closed console');
  const records=log.list();
  await writeFile(join(directory!,'result.json'),JSON.stringify({
    electron:process.versions.electron,node:process.versions.node,pipeErrors,
    fileLogMessages:records.map(record=>record.message),survived:true,
  }));
  app.exit(0);
})().catch(()=>app.exit(1));
