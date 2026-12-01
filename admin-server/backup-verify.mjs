import { resolve } from 'node:path';
import { verifyBackup } from './backup-service.mjs';
if(!process.argv[2]){console.error('请指定备份文件或备份目录；验证不会覆盖生产数据库。');process.exitCode=1;}
else try {console.log(JSON.stringify({verified:true,...await verifyBackup(resolve(process.argv[2]))}));}
catch {console.error('备份恢复验证失败（BACKUP_VERIFY_FAILED）；未修改生产数据库。');process.exitCode=1;}
