import { useState } from 'react';
import { Alert, App, Button, Popconfirm, Space, Tag, Typography } from 'antd';
import { EditOutlined } from '@ant-design/icons';
import { ModalForm, PageContainer, ProFormText, ProTable, type ProColumns } from '@ant-design/pro-components';
import { adminApi } from './api';
import { useManagementTable } from './management-pagination';
import { adminTableSearch } from './presentation';
import type { BootstrapData, DeviceRecord } from './types';
const date=(value?:number)=>value?new Date(value).toLocaleString('zh-CN',{hour12:false}):'—';
export const updateStateLabels:Record<string,string>={idle:'未在更新',checking:'检查中',available:'有可用更新',downloading:'下载中',ready:'等待重启',applying:'正在更新',error:'更新失败','up-to-date':'已是最新',offline:'离线',unsupported:'需更新基础环境'};
const onlineLabels={online:{text:'近期在线',status:'Success'},offline:{text:'未收到近期心跳',status:'Default'},unknown:{text:'离线授权 · 状态未知',status:'Default'},disabled:{text:'设备已停用',status:'Default'},unavailable:{text:'授权无效',status:'Warning'}};
export function DeviceManagementPage({data,reload}:{data:BootstrapData;reload:()=>Promise<void>}) {
 const paged=useManagementTable<DeviceRecord>(data,'devices'),canManage=data.user?.role!=='viewer';
 const [editing,setEditing]=useState<DeviceRecord|null>(null),[filters,setFilters]=useState<Record<string,unknown>>({});
 const {message}=App.useApp();
 const rows=data.devices.filter(row=>Object.entries(filters).every(([key,value])=>!value||(['platform','arch','update_state','authorization_state','online_state','status'].includes(key)
  ? row[key as keyof DeviceRecord]===value : String(row[key as keyof DeviceRecord]??'').toLocaleLowerCase().includes(String(value).trim().toLocaleLowerCase()))));
 const columns:ProColumns<DeviceRecord>[]=[
  {title:'客户',dataIndex:'customer_name',ellipsis:true,width:140},
  {title:'设备备注',dataIndex:'note',ellipsis:true,width:150,render:(_,row)=><Space><span>{row.note||'未设置'}</span>{canManage&&<Button type="text" size="small" aria-label="编辑设备备注" icon={<EditOutlined/>} onClick={()=>setEditing(row)}/>}</Space>},
  {title:'设备码',dataIndex:'device_id',copyable:true,ellipsis:true,width:170,renderText:value=>String(value).length>22?`${String(value).slice(0,12)}…${String(value).slice(-8)}`:value},
  {title:'业务版本',dataIndex:'business_version',width:115,renderText:value=>value||'旧版未上报'},
  {title:'基础版本',dataIndex:'shell_version',width:115,renderText:value=>value||'旧版未上报'},
  {title:'系统',dataIndex:'platform',width:100,valueEnum:{win32:'Windows',linux:'麒麟 / Linux'},render:(_,row)=>row.platform==='win32'?'Windows':row.platform==='linux'?'麒麟 / Linux':'未上报'},
  {title:'架构',dataIndex:'arch',width:90,valueEnum:{x64:'x64',arm64:'ARM64'},renderText:value=>value||'未上报'},
  {title:'更新状态',dataIndex:'update_state',width:150,valueEnum:updateStateLabels,render:(_,row)=><span><Tag color={row.update_state==='error'?'error':'default'}>{updateStateLabels[row.update_state??'']??'未上报'}</Tag>{row.update_error_code&&<Typography.Text type="secondary">{row.update_error_code}</Typography.Text>}</span>},
  {title:'授权',dataIndex:'authorization_state',width:90,valueEnum:{valid:'有效',invalid:'无效'},render:(_,row)=><Tag color={row.authorization_state==='valid'?'success':'default'}>{row.authorization_state==='valid'?'有效':'无效'}</Tag>},
  {title:'在线状态',dataIndex:'online_state',width:190,valueEnum:onlineLabels},
  {title:'绑定',dataIndex:'status',width:95,valueEnum:{active:'已绑定',revoked:'已停用'}},
  {title:'最后心跳',dataIndex:'last_seen_at',width:170,search:false,render:(_,row)=>row.license_mode==='offline'?'离线授权不检测在线':date(row.last_seen_at)},
  {title:'激活时间',dataIndex:'activated_at',search:false,width:170,render:(_,row)=>date(row.activated_at)},
  {title:'操作',valueType:'option',width:80,hideInTable:!canManage,render:(_,row)=>row.status==='active'?<Popconfirm title="确定停用该设备？" description="在线设备下次校验生效，离线许可证不能远程即时停用。" onConfirm={async()=>{await adminApi.revokeDevice(row.id);message.success('设备已停用');await reload();}}><Button type="link" danger>停用</Button></Popconfirm>:null},
 ];
 return <PageContainer title="设备管理" subTitle="识别设备、核对版本和升级结果">
  <Alert className="page-notice" type="info" showIcon message="已绑定与近期在线分别统计" description={`已绑定 ${data.summary?.boundDevices??data.devices.filter(d=>d.status==='active').length} 台 · 授权有效 ${data.summary?.activeDevices??data.devices.filter(d=>d.authorization_state==='valid').length} 台 · 近10分钟在线 ${data.summary?.onlineDevices??data.devices.filter(d=>d.online_state==='online').length} 台。离线许可证无法确认当前在线状态，旧客户端未上报的版本显示为空。`}/>
  <ProTable<DeviceRecord> {...paged} rowKey="id" headerTitle="设备列表" dataSource={data.paginated?undefined:rows} columns={columns} search={{...adminTableSearch,defaultCollapsed:true,collapseRender:collapsed=>collapsed?'更多筛选':'收起筛选'}} onSubmit={setFilters} onReset={()=>setFilters({})} options={{reload}} pagination={{defaultPageSize:10}} scroll={{x:1850}}/>
  <ModalForm<{note:string}> key={editing?.id??'none'} title="设备备注" width={440} open={Boolean(editing)} onOpenChange={open=>{if(!open)setEditing(null);}} initialValues={{note:editing?.note??''}} modalProps={{destroyOnClose:true}} onFinish={async values=>{if(!editing)return false;await adminApi.updateDeviceNote(editing.id,values.note??'');message.success('设备备注已保存');await reload();return true;}}>
   <ProFormText name="note" label="窗口或设备说明" fieldProps={{maxLength:120,showCount:true}} extra="例如：粤海街道1号窗口。不填写账号、密码或业务人员证件信息。"/>
  </ModalForm>
 </PageContainer>;
}
