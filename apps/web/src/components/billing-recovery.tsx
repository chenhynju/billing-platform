'use client';
import {useEffect,useState} from 'react';
import {api} from '@/lib/api';
import {Button} from '@/components/ui';
export function BillingRecovery({operations,refresh}:{operations:Record<string,any>[];refresh:()=>Promise<void>}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [rows,setRows]=useState(operations.filter(o=>['WEBHOOK','RECONCILE','ALERT'].includes(o.kind)));
 useEffect(()=>{let active=true;api.get('/admin/billing/recovery').then(r=>{if(active)setRows(r.data.operations);}).catch(()=>{if(active)setError('恢复任务读取失败');});return()=>{active=false;};},[operations]);
 async function run(id?:string){setBusy(true);setError('');try{await api.post(id?`/admin/billing/recovery/${id}/retry`:'/admin/billing/recovery/flush',{});await refresh();}catch(e:any){setError(e.response?.data?.message??'恢复请求失败');}finally{setBusy(false);}}
 return <div className="p-5 space-y-4"><p className="text-sm text-slate-600">已验签事件先持久化，再同步渠道当前状态。自动重试最多8次；失败告警去重保留，恢复成功后关闭。补偿对账不会创建付款或重新扣款。当前列表仅属于所选客户组织。</p><Button disabled={busy} onClick={()=>run()}>处理已到期恢复任务</Button>{error&&<p role="alert" className="text-red-600">{error}</p>}<div className="overflow-auto"><table className="w-full text-sm text-left"><thead><tr>{['类型','业务键','状态','次数','下次重试','告警 / 结果','操作'].map(h=><th className="p-2" key={h}>{h}</th>)}</tr></thead><tbody>{rows.map(o=><tr key={o.id} className="border-t"><td className="p-2">{o.kind}</td><td className="p-2 break-all">{o.key}</td><td className="p-2">{o.status}</td><td className="p-2">{o.attempts}</td><td className="p-2">{o.nextAttemptAt?new Date(o.nextAttemptAt).toLocaleString():'—'}</td><td className="p-2">{o.error??o.result?.state??'—'}</td><td className="p-2">{o.kind!=='ALERT'&&['FAILED','UNKNOWN','PENDING'].includes(o.status)&&<Button disabled={busy} variant="secondary" size="sm" onClick={()=>run(o.id)}>重试原任务</Button>}</td></tr>)}</tbody></table>{!rows.length&&<p className="text-slate-400 p-3">暂无恢复任务或告警。</p>}</div></div>;
}
