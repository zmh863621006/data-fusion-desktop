import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabaseBackup, runScheduledBackup, recordBackupState } from './backup-service.mjs';
import { backupStatePath } from './operations.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const source=resolve(process.env.ADMIN_DB_PATH ?? resolve(root,'data/admin.sqlite'));
const statusPath=process.env.ADMIN_BACKUP_STATUS_PATH??backupStatePath(source),attempt=Date.now();
try {
 if(process.argv[2]==='--scheduled') {
  const data=dirname(source),directory=process.env.ADMIN_BACKUP_DIRECTORY??join(data,'backups','daily');
  const configFiles=[{path:process.env.ADMIN_LICENSE_PRIVATE_KEY,required:true},{path:process.env.ADMIN_BACKUP_ENV_FILE,required:true},
   ...['update-oss.secure.json','business-oss.secure.json','one-window-oss.secure.json'].map(name=>({path:join(data,name),required:false}))];
  const result=await runScheduledBackup({source,directory,statusPath,configFiles,
   artifactDirectories:{releases:process.env.ADMIN_UPDATE_DIRECTORY??join(data,'releases'),
    'business-releases':process.env.ADMIN_BUSINESS_UPDATE_DIRECTORY??join(data,'business-releases'),
    'business-internal-releases':process.env.ADMIN_BUSINESS_UPDATE_DIRECTORY??join(data,'business-releases')},
   retentionDays:Number(process.env.ADMIN_BACKUP_RETENTION_DAYS??14),maxCopies:Number(process.env.ADMIN_BACKUP_MAX_COPIES??14)});
  console.log(JSON.stringify({status:result.status,files:result.files,verified:result.verified,pruned:result.pruned}));
 }else{
  if(!process.argv[2])throw Object.assign(Error('BACKUP_TARGET_REQUIRED'),{code:'BACKUP_FAILED'});
  await createDatabaseBackup(source,resolve(process.argv[2]));
  await recordBackupState(statusPath,{status:'ok',lastAttemptAt:attempt,lastSuccessAt:attempt,scope:'database-only',code:null});
  console.log(`数据库备份完成：${resolve(process.argv[2])}`);
 }
}catch(error){
 const code=['BACKUP_BUSY','BACKUP_SOURCE_MISSING','BACKUP_VERIFY_FAILED','BACKUP_CONFIG_MISSING'].includes(error.code)?error.code:'BACKUP_FAILED';
 await recordBackupState(statusPath,{status:'error',lastAttemptAt:attempt,code}).catch(()=>{});
 console.error(`备份失败（${code}）。请核对配置、目录权限和磁盘空间；原数据库及已有备份保留。`);process.exitCode=1;
}
