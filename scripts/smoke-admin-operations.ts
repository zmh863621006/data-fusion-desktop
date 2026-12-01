import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import {join,resolve,extname} from 'node:path';
import {app,BrowserWindow} from 'electron';
async function run() {
const now=Date.now();
const directory=await mkdtemp(resolve('.tmp/admin-operations-'));
if(process.env.DATA_FUSION_UI_TEST_PROFILE)app.setPath('userData',process.env.DATA_FUSION_UI_TEST_PROFILE);
const devices=[{id:'synthetic-device',license_id:'synthetic-license',customer_name:'本地测试单位',device_id:'a'.repeat(64),note:'合成窗口1',status:'active',activated_at:now,last_seen_at:now,business_version:'1.1.22',shell_version:'1.1.21',platform:'linux',arch:'arm64',update_state:'error',update_error_code:'UPDATE_DOWNLOAD_FAILED',license_mode:'online',authorization_state:'valid',binding_state:'bound',online_state:'online'}];
const bootstrap={user:{id:'fixture',username:'仅供本地界面验收',role:'admin'},paginated:true,summary:{customers:1,activeLicenses:1,activeDevices:1,boundDevices:1,onlineDevices:1,enabledSystems:1,systemLicenseCounts:{},recentLicenses:[],latestRelease:null},systems:[],tools:[],matters:[],customers:[],licenses:[],devices:[],updates:[],audits:[]};
const ops={checkedAt:now,status:'attention',database:{status:'ok'},disk:{status:'low',availableBytes:150*1024**2,totalBytes:100*1024**3},oss:{configured:true,verified:false,required:true},backup:{status:'error',lastSuccessAt:now-48*3600000,lastAttemptAt:now,code:'BACKUP_FAILED',stale:true,scope:'database-config-artifacts'}};
let noteWrites=0;const blocked:string[]=[],errors:string[]=[];let origin='',main:BrowserWindow;
const server=createServer(async(req,res)=>{
 const url=new URL(req.url??'/',origin||'http://127.0.0.1');
 const json=(value:unknown)=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(value));};
 if(url.pathname==='/api/admin/bootstrap')return json(bootstrap);
 if(url.pathname==='/api/admin/operations')return json(ops);
 if(url.pathname==='/api/admin/devices')return json({rows:devices,total:1,page:1,pageSize:10});
 if(url.pathname==='/api/admin/devices/synthetic-device'&&req.method==='PATCH'){
  let body='';for await(const chunk of req)body+=chunk;const value=JSON.parse(body);if(value.note!=='测试备注已保存'){res.writeHead(400,{'content-type':'application/json'});res.end('{"error":"fixture note mismatch"}');return;}devices[0].note=value.note;noteWrites++;return json({ok:true});
 }
 if(url.pathname.startsWith('/api/')){res.writeHead(404);return res.end('{}');}
 const root=resolve('admin-server/public'),path=resolve(root,url.pathname==='/'?'index.html':url.pathname.slice(1));assert(path.startsWith(root));
 try{const bytes=await readFile(path);res.writeHead(200,{'content-type':({'.js':'text/javascript','.css':'text/css','.html':'text/html'})[extname(path)]??'application/octet-stream'});res.end(bytes);}catch{res.writeHead(404);res.end();}
});
async function dom<T>(code:string):Promise<T>{return main.webContents.executeJavaScript(code);}
async function until(code:string){for(let i=0;i<150;i++){if(await dom(code))return;await new Promise(resolve=>setTimeout(resolve,100));}throw Error('UI expectation timed out: '+code);}
async function capture(name:string){await new Promise(resolve=>setTimeout(resolve,350));assert(await dom('document.documentElement.scrollWidth<=document.documentElement.clientWidth+1'),'Document overflow');await writeFile(join(directory,name+'.png'),(await main.webContents.capturePage()).toPNG());}
try{
 await app.whenReady();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();assert(address&&typeof address!=='string');origin=`http://127.0.0.1:${address.port}`;
 main=new BrowserWindow({show:false,width:1440,height:950,webPreferences:{contextIsolation:true,sandbox:true,offscreen:true,backgroundThrottling:false}});
 main.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const allowed=request.url.startsWith(origin+'/')||request.url.startsWith('data:')||request.url.startsWith('devtools:');if(!allowed)blocked.push(request.url);callback({cancel:!allowed});});
 main.webContents.on('console-message',event=>{if(event.level==='error')errors.push(event.message);});
 await main.loadURL(origin+'/#/operations');await until("document.body.innerText.includes('BACKUP_FAILED')");
 assert(await dom("document.body.innerText.includes('最近36小时没有成功记录')"));
 for(const width of [1440,760]){main.setContentSize(width,950);await capture('operations-'+width);}
 await dom("location.hash='/devices'");await until("document.body.innerText.includes('UPDATE_DOWNLOAD_FAILED')");
 for(const width of [1440,760]){main.setContentSize(width,950);await capture('devices-'+width);}
 main.setContentSize(1440,950);await dom("document.querySelector('button[aria-label=\"编辑设备备注\"]').click()");await until("Boolean(document.querySelector('.ant-modal-content'))");
 await capture('device-note');
 main.webContents.focus();
 await dom("document.querySelector('.ant-modal input[maxlength=\"120\"]').focus();document.querySelector('.ant-modal input[maxlength=\"120\"]').select()");
 await main.webContents.insertText('测试备注已保存');
 await until("document.querySelector('.ant-modal input[maxlength=\"120\"]').value==='测试备注已保存'");
 await new Promise(resolve=>setTimeout(resolve,250));
 await dom("document.querySelector('.ant-modal form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))");await until("document.querySelector('.ant-table-tbody')?.innerText.includes('测试备注已保存')");
 assert.equal(noteWrites,1);assert.deepEqual(blocked,[]);assert.deepEqual(errors,[]);
 await writeFile(join(directory,'result.json'),JSON.stringify({passed:true,widths:[1440,760],noteWrites,blocked,errors}));console.log(JSON.stringify({passed:true,directory}));
 main.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));app.exit(0);
}catch(error){console.error(error);if(main!)await writeFile(join(directory,'failure.png'),(await main.webContents.capturePage()).toPNG()).catch(()=>{});server.close();app.exit(1);}
}
void run();
