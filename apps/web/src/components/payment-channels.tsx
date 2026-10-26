'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Eye, EyeOff, LockKeyhole } from 'lucide-react';
import { api } from '@/lib/api';
import { Button, Card, Field, Input, Select } from './ui';
import { PaymentChannelHelp } from './payment-channel-help';
type Channel={provider:string;revision:number;source:string;fields:{name:string;configured:boolean}[]};
const names:Record<string,string>={stripe:'Stripe',paypal:'PayPal',wechat:'微信直连',alipay:'支付宝直连'};
const error=(e:any)=>e.response?.data?.message??'操作失败，请稍后重试';
function SecretField({name,configured,password,provider,value,onChange,onError}:{name:string;configured:boolean;password:string;provider:string;value:string;onChange:(v:string)=>void;onError:(v:string)=>void}){
  const [revealed,setRevealed]=useState(''),[show,setShow]=useState(false);
  const generation=useRef(0),holding=useRef(false);
  const hide=useCallback(()=>{holding.current=false;generation.current++;setShow(false);setRevealed('');},[]);
  useEffect(()=>{const visibility=()=>{if(document.hidden)hide();};window.addEventListener('blur',hide);document.addEventListener('visibilitychange',visibility);return()=>{holding.current=false;window.removeEventListener('blur',hide);document.removeEventListener('visibilitychange',visibility);};},[hide]);
  async function read(){if(value)return value;if(!password)throw new Error('请先输入管理员密码');return (await api.post(`/admin/billing/channels/${provider}/secret`,{field:name,password})).data.value as string;}
  async function reveal(){holding.current=true;const n=++generation.current;try{const secret=await read();if(holding.current&&n===generation.current){setRevealed(secret);setShow(true);}}catch(e:any){if(n===generation.current)onError(e.response?error(e):e.message);}}
  async function copy(){try{const secret=await read();await navigator.clipboard.writeText(secret);onError('已复制到剪贴板，请妥善保管。');}catch(e:any){onError(e.response?error(e):e.message??'复制失败');}}
  return <Field label={name}><div className="relative"><Input aria-label={name} type={show?'text':'password'} autoComplete="off" spellCheck={false} className="pr-20 font-mono" placeholder={configured?'已保存 · 留空保留原值':'尚未配置'} value={show?revealed:value} readOnly={show} onPaste={e=>{const text=e.clipboardData.getData('text');if(text.includes('-----BEGIN')){e.preventDefault();onChange(text.trim());}}} onChange={e=>onChange(e.target.value)}/><div className="absolute inset-y-0 right-2 flex items-center gap-2"><button type="button" aria-label={`长按查看 ${name}`} title="按住查看，松开隐藏（键盘按住空格）" className="touch-none text-slate-500" onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);void reveal();}} onPointerUp={hide} onPointerCancel={hide} onLostPointerCapture={hide} onBlur={hide} onContextMenu={e=>e.preventDefault()} onKeyDown={e=>{if((e.key===' '||e.key==='Enter')&&!e.repeat){e.preventDefault();void reveal();}}} onKeyUp={e=>{if(e.key===' '||e.key==='Enter')hide();}}>{show?<EyeOff size={17}/>:<Eye size={17}/>}</button><button type="button" aria-label={`复制 ${name}`} title="复制" className="text-slate-500" onClick={()=>void copy()}><Copy size={16}/></button></div></div></Field>;
}
export function PaymentChannels(){
  const [channels,setChannels]=useState<Channel[]>([]),[provider,setProvider]=useState('stripe'),[ready,setReady]=useState(false),[password,setPassword]=useState(''),[draft,setDraft]=useState<Record<string,string>>({}),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const active=useRef(true);useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  const load=useCallback(async()=>{try{const {data}=await api.get('/admin/billing/channels');if(active.current){setChannels(data.channels);setReady(data.vaultReady);}}catch(e){if(active.current)setNotice(error(e));}},[]);
  useEffect(()=>{void load();},[load]);
  const channel=channels.find(x=>x.provider===provider);
  async function save(){if(!channel)return;setBusy(true);setNotice('');try{await api.post(`/admin/billing/channels/${provider}`,{values:Object.fromEntries(Object.entries(draft).filter(([,v])=>v!=='')),revision:channel.revision,password});if(active.current){setDraft({});setPassword('');setNotice('已加密保存。渠道通常在5秒内更新；保存不代表商户权限或真实付款验收完成。');await load();}}catch(e){if(active.current)setNotice(error(e));}finally{if(active.current)setBusy(false);}}
  const apiBase=(process.env.NEXT_PUBLIC_API_URL||'http://localhost:3001/api/v1').replace(/\/$/,'');
  return <div className="space-y-5"><Card className="p-5"><h2 className="flex items-center gap-2 text-lg font-semibold"><LockKeyhole size={20}/>支付渠道配置</h2><p className="mt-2 text-sm text-slate-500">平台级商户参数，仅平台管理员可访问。只返回配置状态；读取明文和保存需要再次验证密码。已有商户切换需独立迁移。</p><div className="mt-4 max-w-sm"><Select aria-label="支付配置渠道" value={provider} onChange={e=>{setProvider(e.target.value);setDraft({});setPassword('');setNotice('');}}>{Object.entries(names).map(([p,n])=><option key={p} value={p}>{n}</option>)}</Select></div></Card>
    <PaymentChannelHelp provider={provider}/>
    {(provider==='stripe'||provider==='paypal')&&<Card className="p-4"><p className="text-sm font-medium">回调地址（复制到渠道控制台）</p><code className="break-all text-sm">{apiBase}/billing/{provider}/webhook</code><Button variant="ghost" onClick={()=>void navigator.clipboard.writeText(`${apiBase}/billing/${provider}/webhook`).then(()=>setNotice('回调地址已复制')).catch(()=>setNotice('复制失败，请手动复制地址'))}><Copy size={14}/>复制地址</Button></Card>}
    {!ready&&<p role="status" className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">保险库尚未初始化。运维需部署数据库迁移并设置 PAYMENT_CONFIG_MASTER_KEY；之后渠道参数均通过此表单维护。现有环境变量暂时保留兼容。</p>}
    <Card className="p-5"><div className="mb-4 text-sm text-slate-500">配置版本 {channel?.revision??0} · {channel?.source==='vault'?'加密保险库':'现有部署配置'}</div><Field label="验证当前管理员密码"><Input aria-label="支付配置管理员密码" type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)}/></Field><div key={provider} className="mt-5 grid gap-4 md:grid-cols-2">{channel?.fields.map(f=><SecretField key={f.name} {...f} provider={provider} password={password} value={draft[f.name]??''} onChange={v=>setDraft(d=>({...d,[f.name]:v}))} onError={setNotice}/>)}</div><p className="mt-4 text-xs text-slate-500">输入新值更新，留空保留；私钥使用完整 PEM 内容。*_ENABLED 填 true/false，ALIPAY_ENV 填 sandbox/live。参数不会保存到浏览器存储。</p><Button className="mt-4" disabled={!ready||!password||busy} onClick={()=>void save()}>{busy?'保存中…':'验证并加密保存'}</Button></Card>{notice&&<p role="status" className="rounded-lg border bg-slate-50 p-4 text-sm">{notice}</p>}
  </div>;
}
