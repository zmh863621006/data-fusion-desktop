import { it, expect } from 'vitest';
import { NodeSqliteDriver } from '../storage/database';
import { SqliteLocalRepository } from '../storage/sqlite-repository';
import { SqlitePlatformStore } from '../storage/platform-store';
import { applyEnterpriseResult, enterpriseInput } from './service';

it('persists name-confirmed standard code and legal person into the ledger and batch while retaining raw evidence',async()=>{
  const driver=new NodeSqliteDriver(':memory:');
  try {
    const repository=new SqliteLocalRepository(driver);await repository.initialize();
    const store=new SqlitePlatformStore(driver);await store.initialize();
    await store.save({id:'named-task',type:'data-return',name:'名称匹配测试',status:'completed',progress:{current:1,total:1},createdAt:1});
    const original={id:'named',qymc:'标准名称示例公司',xydm:'91440300987654321R',cardNumber:'91440300987654321R'};
    const enriched=applyEnterpriseResult('government-info',original,enterpriseInput('government-info',original)!,{requestId:'named',status:'success',reason:'原代码留档',matchBasis:'name',enterprise:{id:'canonical',name:original.qymc,creditCode:'91440300123456789Q',legalPerson:'标准法人',source:'aliyun-name',updatedAt:1}});
    await repository.upsert({systemId:'government-info',matterId:'matter',recordKey:'named',data:original,firstSeenAt:1,updatedAt:2});
    await store.replaceTaskOutput('named-task','government-info','matter',[{recordKey:'named',data:original}]);
    await store.applyEnterpriseEnrichment('government-info','matter','named',original,enriched);
    for(const data of [(await repository.find('government-info','matter','named'))!.data,(await store.listTaskOutput('named-task')).rows[0].data])expect(data).toMatchObject({xydm:'91440300123456789Q',frdb:'标准法人',cardNumber:original.cardNumber,enterpriseEnrichment:{status:'success',matchBasis:'name',before:{xydm:original.xydm}}});
  }finally{await driver.close()}
});

it('enterprise results backfill current and historical snapshots without overwriting concurrent edits or changing pagination order',async()=>{
  const driver=new NodeSqliteDriver(':memory:');
  try {
    const repository=new SqliteLocalRepository(driver);await repository.initialize();
    const store=new SqlitePlatformStore(driver);await store.initialize();
    await store.save({id:'task',type:'data-return',name:'测试',status:'completed',progress:{current:1,total:1},createdAt:1});
    const original={id:'1',qymc:'错字公司'},enriched={...original,frdb:'后台法人'};
    await repository.upsert({systemId:'government-info',matterId:'matter',recordKey:'1',data:original,firstSeenAt:1,updatedAt:2});
    await store.replaceTaskOutput('task','government-info','matter',[{recordKey:'1',data:original}]);
    await store.applyEnterpriseEnrichment('government-info','matter','1',original,enriched);
    expect((await repository.find('government-info','matter','1'))?.data).toEqual(enriched);
    expect((await repository.find('government-info','matter','1'))?.updatedAt).toBe(2);
    expect((await store.listTaskOutput('task')).rows[0].data).toEqual(enriched);
    expect(await repository.listVersions('government-info','matter','1')).toHaveLength(1);
    await store.updateRecord('government-info','matter','1','1',{...enriched,frdb:'手工法人'});
    await store.applyEnterpriseEnrichment('government-info','matter','1',enriched,{...enriched,frdb:'后台新法人'});
    expect((await repository.find('government-info','matter','1'))?.data.frdb).toBe('手工法人');
    expect((await store.listTaskOutput('task')).rows[0].data.frdb).toBe('后台新法人');
    expect(await repository.listVersions('government-info','matter','1')).toHaveLength(2);
  } finally { await driver.close(); }
});
