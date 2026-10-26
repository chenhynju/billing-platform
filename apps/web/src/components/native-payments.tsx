'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { Button, Card, Field, Input, Select } from './ui';
type Row=Record<string,any>;
function PaymentQr({value}:{value:string}){
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{let active=true;void import('qrcode').then(q=>{if(active&&canvas.current)void q.toCanvas(canvas.current,value,{width:240,margin:2,errorCorrectionLevel:'M'});});return()=>{active=false;};},[value]);
  return <canvas ref={canvas} aria-label="付款二维码" role="img"/>;
}
export function NativePayments({plans}:{plans:Row[]}){
  const [provider,setProvider]=useState('alipay'),[code,setCode]=useState(''),[seats,setSeats]=useState(1),[orders,setOrders]=useState<Row[]>([]),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const key=useRef(''),active=useRef(true);
  async function load(){try{const r=await api.get('/admin/billing/native');if(active.current)setOrders(r.data);}catch(e:any){if(active.current)setNotice(e.response?.data?.message??'读取订单失败');}}
  useEffect(()=>{active.current=true;key.current=crypto.randomUUID();void load();return()=>{active.current=false;};},[]);
  async function action(path:string,body:Row={}){setBusy(true);try{const r=await api.post('/admin/billing/native/'+path,body);if(active.current){setNotice(r.data.state==='PAID'?'渠道付款已核对并授予有限期权益。':`订单状态：${r.data.state}。权益以服务端核对为准。`);await load();}}catch(e:any){if(active.current){setNotice(e.response?.data?.message??'请求失败，请同步原订单');await load();}}finally{if(active.current)setBusy(false);}}
  const available=plans.filter(p=>p.purchaseMode==='FIXED_TERM'&&p.currency==='cny'&&p.publication==='PUBLISHED'&&p.status==='NORMAL');
  return <div className="space-y-4"><Card className="p-5"><h2 className="text-lg font-semibold">微信 / 支付宝商户直连</h2><p className="my-3 text-sm text-slate-500">人民币固定期限一次付款，到期不续费。先在“支付渠道配置”完成签约参数；此入口不经过 Stripe。真实收款在沙箱部署中默认禁止。</p><div className="grid gap-4 md:grid-cols-3"><Field label="渠道"><Select value={provider} onChange={e=>setProvider(e.target.value)}><option value="alipay">支付宝当面付</option><option value="wechat">微信 Native</option></Select></Field><Field label="人民币固定期限套餐"><Select value={code} onChange={e=>setCode(e.target.value)}><option value="">请选择</option>{available.map(p=><option key={p.code} value={p.code}>{p.name} · {p.termDays}天</option>)}</Select></Field><Field label="购买数量（非席位套餐填1）"><Input type="number" min="1" max="1000000" value={seats} onChange={e=>setSeats(Number(e.target.value))}/></Field></div><Button className="mt-4" disabled={busy||!code} onClick={()=>void action(provider+'/checkout',{planCode:code,seats,key:key.current})}>生成付款二维码</Button><p className="mt-3 text-xs text-slate-500">重试使用相同幂等键。已有订单未核对前不能更换套餐或再次下单。直连退款和自动拉取渠道资金账单尚待接入；当前请在渠道控制台处理并留存记录。</p></Card>{notice&&<p role="status" className="rounded-lg bg-blue-50 p-4 text-sm">{notice}</p>}{orders.map(o=><Card key={o.id} className="p-5"><div className="flex flex-wrap items-center justify-between gap-2"><div><div className="font-medium">{o.provider==='wechat'?'微信支付':'支付宝'} · {o.state}</div><code className="text-xs text-slate-500">{o.id}</code><p className="text-sm">¥{(o.snapshot.amount/100).toFixed(2)} · {o.snapshot.seats}席位 · {o.snapshot.termDays}天</p></div><Button variant="secondary" disabled={busy} onClick={()=>void action('orders/'+o.id+'/reconcile')}>同步原订单</Button></div>{o.qr_url&&o.state==='OPEN'&&<div className="mt-4"><PaymentQr value={o.qr_url}/><p className="text-xs text-slate-500">请用{ o.provider==='wechat'?'微信':'支付宝'}扫描。二维码出现不代表已付款。</p></div>}</Card>)}</div>;
}
