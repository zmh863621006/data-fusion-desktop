import { useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Descriptions, Row, Spin, Tag } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { PageContainer } from '@ant-design/pro-components';
import { adminApi } from './api';
import type { OperationsSnapshot } from './types';
const date=(value:number|null)=>value?new Date(value).toLocaleString('zh-CN',{hour12:false}):'暂无';
const size=(value:number|null)=>value===null?'无法读取':`${(value/1024**3).toFixed(1)} GB`;
export function OperationsDetails({value}:{value:OperationsSnapshot}) {
 return <><Alert className="page-notice" type={value.status==='ok'?'success':value.status==='attention'?'error':'warning'} showIcon message={value.status==='ok'?'运行依赖正常':'有运维项目需要检查'} description={`检查时间：${date(value.checkedAt)}。此页面只读，不会触发付费查询、业务回流或修改生产数据。`}/>
  <Row gutter={[16,16]}><Col xs={24} md={12}><Card title="数据库与磁盘" bordered={false}><Descriptions column={1}>
   <Descriptions.Item label="数据库快检"><Tag color={value.database.status==='ok'?'success':'error'}>{value.database.status==='ok'?'通过':'未通过，请检查'}</Tag></Descriptions.Item>
   <Descriptions.Item label="可用空间"><Tag color={value.disk.status==='low'?'error':'default'}>{size(value.disk.availableBytes)}</Tag>{value.disk.status==='low'?'可用空间不足，可能影响保存和更新':''}</Descriptions.Item>
   <Descriptions.Item label="磁盘总量">{size(value.disk.totalBytes)}</Descriptions.Item>
  </Descriptions></Card></Col><Col xs={24} md={12}><Card title="文件服务" bordered={false}><Descriptions column={1}>
   <Descriptions.Item label="OSS 配置"><Tag color={value.oss.configured?'success':'default'}>{!value.oss.required?'此内网部署不使用OSS':value.oss.configured?'已配置':'未配置'}</Tag></Descriptions.Item>
   <Descriptions.Item label="验证范围">只检查配置是否就绪；未发起网络连通性或付费接口调用。</Descriptions.Item>
  </Descriptions></Card></Col><Col span={24}><Card title="备份与恢复检查" bordered={false}><Descriptions column={{xs:1,md:2}}>
   <Descriptions.Item label="最近任务"><Tag color={value.backup.status==='error'?'error':value.backup.status==='ok'&&!value.backup.stale?'success':'warning'}>{{missing:'没有备份记录',running:'正在备份',ok:'最近任务完成',error:'最近任务失败'}[value.backup.status]}</Tag></Descriptions.Item>
   <Descriptions.Item label="备份时效">{value.backup.stale?'最近36小时没有成功记录，请检查计划任务':'最近36小时有成功备份'}</Descriptions.Item>
   <Descriptions.Item label="最近成功">{date(value.backup.lastSuccessAt)}</Descriptions.Item>
   <Descriptions.Item label="最近尝试">{date(value.backup.lastAttemptAt)}</Descriptions.Item>
   <Descriptions.Item label="范围">{value.backup.scope==='database-config-artifacts'?'数据库、部署配置与本地版本产物':value.backup.scope==='database-only'?'仅数据库，请另行保管配置和签名密钥':'尚无范围记录'}</Descriptions.Item>
   {value.backup.code&&<Descriptions.Item label="错误码">{value.backup.code}</Descriptions.Item>}
  </Descriptions><p>自动备份会校验文件摘要，并在临时目录验证数据库恢复；不会覆盖当前运行库。备份应由运维人员定期转存到独立存储。</p></Card></Col></Row></>;
}
export function OperationsPage() {
 const [value,setValue]=useState<OperationsSnapshot|null>(null),[error,setError]=useState(''),[revision,setRevision]=useState(0),[loading,setLoading]=useState(true);
 useEffect(()=>{const controller=new AbortController();setLoading(true);setError('');void adminApi.operations(controller.signal).then(result=>{if(!controller.signal.aborted)setValue(result);}).catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'读取运维状态失败');}).finally(()=>{if(!controller.signal.aborted)setLoading(false);});return()=>controller.abort();},[revision]);
 return <PageContainer title="运维状态" subTitle="依赖检查和备份记录" extra={<Button icon={<ReloadOutlined/>} loading={loading} onClick={()=>setRevision(v=>v+1)}>重新检查</Button>}>
  {error&&<Alert className="page-notice" type="error" showIcon message={error}/>}{loading&&!value?<Spin tip="正在检查运行依赖…"/>:value&&<OperationsDetails value={value}/>}
 </PageContainer>;
}
