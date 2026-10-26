'use client';
import { PaymentChannels } from '@/components/payment-channels';
import { NativePayments } from '@/components/native-payments';

import { BillingRecovery } from '@/components/billing-recovery';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { CreditCard, FileText, Layers3, RefreshCw, Plus, TicketPercent, Activity, ArrowUpRight } from 'lucide-react';
import { Card, Button, Badge, Input, Field, Select, Modal, Empty } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { PayPalBilling } from '@/components/paypal-billing';
import { BillingLifecycle, MeterEditor } from '@/components/billing-lifecycle';
import { BenefitDefinitions, BenefitEditor, BenefitMatrix, BenefitInputs, Definition } from '@/components/billing-benefits';

type Row = Record<string, any>;
const tabs = ['套餐配置', '权益目录', '权益矩阵', '客户订阅', '用量计费', '优惠券', '账单与退款', '恢复与告警', '事件与对账', '订阅变更', '计量投递', '催收', '收入核对', 'PayPal订阅', '支付渠道配置', '直连支付'] as const;
type Tab = typeof tabs[number];
const label: Record<string, string> = { DRAFT: '草稿', PUBLISHED: '已发布', ARCHIVED: '已归档', LEGACY: '历史套餐', ACTIVE: '生效中', PAST_DUE: '逾期', CANCELED: '已取消', PENDING: '待确认', UNKNOWN: '结果待核对', SUBMITTED: '已提交计量', SUCCEEDED: '已完成', FAILED: '失败', paid: '已支付', open: '待支付', draft: '草稿', refunded: '已退款', partially_refunded: '部分退款', unpaid: '未支付', failed: '支付失败' };
const money = (minor: number, currency = 'usd') => new Intl.NumberFormat('zh-CN', { style: 'currency', currency }).format(minor / 100);
const message = (e: any) => { const m = e.response?.data?.message; return Array.isArray(m) ? m.join('；') : m ?? e.message ?? '请求失败'; };
const initialPlan = { purchaseMode: 'RECURRING', termDays: 30, termMinor: 2900, stripeTermPriceId: '', trialDays: 0, seatBased: false, pricingMode: 'FIXED', meters: [] as Row[], code: '', name: '', monthlyMinor: 2900, yearlyMinor: 29000, currency: 'usd', seatsIncluded: 5, aiCredits: 100000, maxProjects: 20, storageGb: 10, features: { audit: true } as Record<string, boolean>, benefits: {} as BenefitInputs, stripeMonthlyPriceId: '', stripeYearlyPriceId: '', stripeMeteredPriceId: '', meterEventName: '', usageUnitAmount: 0 };

export default function BillingPage() {
  const user = useAuthStore(s => s.user);
  const orgId = useAuthStore(s => s.currentOrgId);
  const organizations = useAuthStore(s => s.organizations);
  const [tab, setTab] = useState<Tab>('套餐配置');
  const [plans, setPlans] = useState<Row[]>([]);
  const [definitions, setDefinitions] = useState<Definition[]>([]);
  const [snapshot, setData] = useState<Row>({ subscriptions: [], invoices: [], operations: [], coupons: [], events: [] });
  const [snapshotOrg,setSnapshotOrg] = useState<string|null>(null);
  const data = snapshotOrg===orgId?snapshot:{ subscriptions: [], invoices: [], operations: [], coupons: [], events: [] };
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [modal, setModal] = useState<'plan' | 'coupon' | 'usage' | 'refund' | 'checkout' | null>(null);
  const [plan, setPlan] = useState(initialPlan);
  const [editId, setEditId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Row>({});
  const [detail, setDetail] = useState<Row | null>(null);
  const request = useRef(0);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const refresh = useCallback(async () => {
    if (!user?.isPlatformAdmin || !orgId) { setLoading(false); return; }
    const generation = ++request.current;
    try {
      const [p, s, d] = await Promise.all([api.get('/admin/billing/plans'), api.get('/admin/billing/snapshot'), api.get('/admin/billing/benefit-definitions')]);
      if (!active.current || generation !== request.current) return;
      setPlans(p.data); setData(s.data); setSnapshotOrg(orgId); setDefinitions(d.data); setError('');
    } catch (e) { if (active.current && generation === request.current) setError(message(e)); }
    finally { if (active.current && generation === request.current) setLoading(false); }
  }, [user?.isPlatformAdmin, orgId]);
  useEffect(() => { refresh(); }, [refresh]);
  async function action(path: string, body: Row = {}, method: 'post' | 'patch' = 'post') {
    setBusy(true); setError(''); setNotice('');
    try {
      const response = await api[method]('/admin/billing/' + path, body);
      if (!active.current) return;
      const result = response.data;
      setNotice(result.url ? (path === 'portal' ? 'Stripe订阅管理入口已创建；此操作不会新建付款。' : '收银台已创建，请把链接交给客户完成支付；权益以签名事件确认。') : '操作已保存。渠道提交、支付完成及退款成功分别显示。');
      if (result.url) setDetail({ ...(path === 'portal' ? { portalUrl: result.url } : { checkoutUrl: result.url }), sessionId: result.sessionId, trialDaysApplied:result.trialDaysApplied, purchasedSeats:result.seats });
      setModal(null); await refresh();
    } catch (e) { if (active.current) setError(message(e)); }
    finally { if (active.current) setBusy(false); }
  }
  function open(kind: NonNullable<typeof modal>, row?: Row) {
    setError(''); setEditId(kind === 'plan' && row ? row.id : null); setPlan(row && kind === 'plan' ? { ...initialPlan, ...row, benefits: Object.fromEntries(Object.entries(row.benefits ?? {}).map(([key, item]: [string, any]) => [key, { value: item.value, ...(item.period ? { period: item.period } : {}) }])), monthlyMinor: Math.round(Number(row.priceMonthly) * 100), yearlyMinor: Math.round(Number(row.priceYearly) * 100), stripeTermPriceId: row.stripeTermPriceId ?? '', stripeMonthlyPriceId: row.stripeMonthlyPriceId ?? '', stripeYearlyPriceId: row.stripeYearlyPriceId ?? '', stripeMeteredPriceId: row.stripeMeteredPriceId ?? '', meterEventName: row.meterEventName ?? '' } : { ...initialPlan, features: { audit: true } });
    setDraft({ key: crypto.randomUUID(), code: '', percentOff: 20, maxRedemptions: 100, expiresAt: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 16), quantity: 100, occurredAt: new Date().toISOString().slice(0, 16), invoiceId: row?.id, amount: row ? Math.max(0, row.amountPaid - row.amountRefunded) : 0, reason: 'requested_by_customer', planCode: plans.find(p => p.publication === 'PUBLISHED')?.code ?? '', interval: 'monthly', seats: 1 });
    setModal(kind);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (modal === 'plan') {
      const body: Row = Object.fromEntries(Object.keys(initialPlan).map(key => [key, (plan as Row)[key]]));
      for (const key of ['stripeTermPriceId', 'stripeMonthlyPriceId', 'stripeYearlyPriceId', 'stripeMeteredPriceId', 'meterEventName']) if (!body[key]) delete body[key];
      void action(editId ? `plans/${editId}` : 'plans', body, editId ? 'patch' : 'post');
    } else if (modal === 'coupon') void action('coupons', { key: draft.key, code: draft.code, percentOff: Number(draft.percentOff), maxRedemptions: Number(draft.maxRedemptions), expiresAt: new Date(draft.expiresAt + 'Z').toISOString() });
    else if (modal === 'usage') void action('usage', { key: draft.key, quantity: Number(draft.quantity), occurredAt: new Date(draft.occurredAt + 'Z').toISOString() });
    else if (modal === 'refund') void action('refunds', { key: draft.key, invoiceId: draft.invoiceId, amount: Number(draft.amount), reason: draft.reason });
    else if (modal === 'checkout') void action('checkout', { planCode: draft.planCode, interval: plans.find(p=>p.code===draft.planCode)?.purchaseMode==='FIXED_TERM'?'fixed_term':draft.interval, seats: Number(draft.seats), paymentMethod: draft.paymentMethod??'card' });
  }
  function copyPlan(row: Row) {
    open('plan', row);
    setEditId(null);
    setPlan(previous => ({ ...previous, code: '', name: row.name + '（副本）', stripeTermPriceId: '', stripeMonthlyPriceId: '', stripeYearlyPriceId: '', stripeMeteredPriceId: '', meterEventName: '', usageUnitAmount: 0, meters: previous.meters.map(m=>({...m,priceId:''})) }));
  }
  if (!user?.isPlatformAdmin) return <div className="p-8"><Card className="p-8"><h1 className="text-xl font-semibold">仅限平台计费管理员</h1><p className="mt-3 text-sm text-slate-500">此处管理套餐目录、客户计费和退款。组织 Owner 身份不授予平台运营权限。</p></Card></div>;
  const orgName = organizations.find(o => o.id === orgId)?.name ?? '当前组织';
  const config = data.configuration;
  return <div className="p-6 lg:p-8 max-w-[1600px] mx-auto space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div><div className="text-xs font-semibold tracking-widest text-blue-600 mb-2">BILLING OPERATIONS</div><h1 className="text-2xl font-semibold tracking-tight text-slate-900">套餐配置与计费</h1><p className="text-sm text-slate-500 mt-2">维护产品价格与权益，跟踪客户账单及支付生命周期。</p></div>
      <div className="flex gap-2 items-center"><Badge tone={config?.enabled && config?.mode !== 'fixture' ? 'green' : 'amber'}>{config?.mode === 'fixture' ? 'Stripe 合成替身' : config?.enabled ? 'Stripe ' + config.mode : 'Stripe 未配置'}</Badge><Button variant="secondary" disabled={busy || loading} onClick={() => refresh()}><RefreshCw size={14} />刷新</Button></div>
    </div>
    <div className="rounded-xl bg-blue-50 border border-blue-100 p-4 text-sm text-blue-900">全局套餐目录 · 客户账务范围：<strong>{orgName}</strong><span className="block mt-1 text-xs text-blue-700">通过左侧组织切换查看已授权客户。发布套餐不修改已有订阅；调价使用新的套餐版本。</span></div>
    <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
      <Stat icon={<Layers3 size={18} />} name="已发布套餐" value={String(plans.filter(p => p.publication === 'PUBLISHED').length)} hint="可用于新订阅的价格版本" />
      <Stat icon={<CreditCard size={18} />} name="当前客户有效订阅" value={String(data.subscriptions.filter((s: Row) => s.status === 'ACTIVE').length)} hint="渠道状态核对后确认" />
      <Stat icon={<FileText size={18} />} name="待支付账单" value={String(data.invoices.filter((i: Row) => i.status === 'open').length)} hint="支持主动对账恢复" />
      <Stat icon={<Activity size={18} />} name="待确认操作" value={String(data.operations.filter((o: Row) => ['PENDING', 'UNKNOWN'].includes(o.status)).length)} hint="保留原操作，不重复创建" />
    </div>
    <div className="flex gap-1 overflow-x-auto border-b border-slate-200" role="tablist" aria-label="计费功能">{tabs.map(t => <button role="tab" aria-selected={t === tab} key={t} onClick={() => { setTab(t); setError(''); setNotice(''); }} className={`px-4 py-3 text-sm whitespace-nowrap border-b-2 ${t === tab ? 'border-blue-600 text-blue-700 font-semibold' : 'border-transparent text-slate-500 hover:text-slate-800'}`}>{t}</button>)}</div>
    {error && <div role="alert" className="p-4 rounded-lg bg-red-50 text-sm text-red-700">{error}</div>}
    {notice && <div role="status" className="p-4 rounded-lg bg-emerald-50 text-sm text-emerald-800">{notice}</div>}
    {loading || snapshotOrg!==orgId ? <Empty text="正在加载计费数据…" /> : <Card className="overflow-hidden">
      <div className="p-5 flex flex-wrap justify-between items-center border-b border-slate-100 gap-3"><div><h2 className="font-semibold text-slate-900">{tab}</h2><p className="text-xs text-slate-500 mt-1">{tab === '套餐配置' ? '草稿 → 渠道与金额校验 → 发布 → 归档；历史订阅保留原配置' : tab === '权益目录' ? '建立可跨套餐复用的服务权益；定义保存后语义固定' : tab === '权益矩阵' ? '选择版本比较价格与服务范围；草稿不会授予客户权益' : `${orgName} · 金额以货币最小单位存储，状态以渠道确认结果为准`}</p></div>
        {tab === '套餐配置' && <Button onClick={() => open('plan')}><Plus size={14} />新建套餐版本</Button>}
        {tab === '客户订阅' && <div className="flex gap-2"><Button variant="secondary" disabled={busy || !config?.enabled || !data.subscriptions.some((s:Row)=>s.provider==='stripe'&&['ACTIVE','PAST_DUE'].includes(s.status))} onClick={() => action('portal')}>管理现有Stripe订阅</Button><Button disabled={busy || !config?.enabled} onClick={() => open('checkout')}>创建Stripe付款链接<ArrowUpRight size={14} /></Button></div>}
        {tab === '优惠券' && <Button disabled={busy || !config?.enabled} onClick={() => open('coupon')}><TicketPercent size={14} />创建优惠券</Button>}
        {tab === '用量计费' && <Button disabled={busy || !config?.enabled} onClick={() => open('usage')}>登记用量</Button>}
      {tab === '事件与对账' && <Button disabled={busy || !config?.enabled} onClick={() => action('reconcile')}>{busy ? '正在对账…' : '同步 Stripe 当前状态'}</Button>}
      </div>
      {tab === '支付渠道配置' && <PaymentChannels key={orgId}/>}
      {tab === '直连支付' && <NativePayments key={orgId} plans={plans}/>}
      {tab === 'PayPal订阅' && <PayPalBilling key={orgId} plans={plans} refresh={refresh}/>}
      {tab === '套餐配置' && <Table headings={['套餐 / 版本编码', '固定价格', '权益配额', '按量价格', '状态', '操作']} rows={plans.map(p => [<div key={p.id}><b>{p.name}</b><p className="text-xs text-slate-400 mt-1">{p.code}</p></div>, p.purchaseMode === 'FIXED_TERM' ? `${money(p.termMinor, p.currency)} / ${p.termDays}天${p.seatBased ? ' / 席位' : ''} · 不续费` : `${money(Number(p.priceMonthly) * 100, p.currency)} / 月 · ${money(Number(p.priceYearly) * 100, p.currency)} / 年`, `${p.seatsIncluded} 席位 · ${p.aiCredits.toLocaleString()} tokens · ${p.maxProjects} 项目 · ${p.storageGb} GB`, p.meters?.length ? p.meters.map((m: Row) => `${m.key}: ${money(m.unitAmount, p.currency)} / 单位`).join('；') : p.meterEventName ? `${money(p.usageUnitAmount, p.currency)} / 单位 · ${p.meterEventName}` : '未启用', <Status key="status" value={p.publication} />, <div key="actions" className="flex gap-2"><Button size="sm" variant="secondary" disabled={busy} onClick={() => copyPlan(p)}>复制为新档位</Button>{p.publication === 'DRAFT' && <Button size="sm" variant="secondary" disabled={busy} onClick={() => open('plan', p)}>编辑草稿</Button>}{p.publication === 'DRAFT' && <Button size="sm" disabled={busy} onClick={() => action(`plans/${p.id}/publish`)}>校验并发布</Button>}{p.publication !== 'ARCHIVED' && p.code !== 'FREE' && <Button size="sm" variant="secondary" disabled={busy} onClick={() => action(`plans/${p.id}/archive`)}>归档</Button>}<Button size="sm" variant="ghost" onClick={() => setDetail(p)}>详情</Button></div>])} />}
      {['订阅变更','计量投递','催收','收入核对'].includes(tab) && <BillingLifecycle key={orgId} tab={tab} plans={plans} data={data} refresh={refresh} />}
      {tab === '权益目录' && <BenefitDefinitions definitions={definitions} refresh={refresh} />}
      {tab === '权益矩阵' && <BenefitMatrix definitions={definitions} plans={plans} />}
      {tab === '客户订阅' && <Table headings={['订阅编号', '套餐版本', '渠道', '状态', '账期结束', '到期取消']} rows={data.subscriptions.map((s: Row) => [s.externalId ?? s.id, s.plan?.code, s.provider==='stripe_fixed_term'?'Stripe · 固定期限':s.provider, <Status key="status" value={s.status} />, new Date(s.currentPeriodEnd).toLocaleString(), s.provider==='stripe_fixed_term'?'不自动续费':s.cancelAtPeriodEnd ? '是' : '否'])} />}
      {tab === '用量计费' && <><p className="p-5 text-xs text-slate-500">用量提交不代表已出账或已收款。仅接收有效按量订阅账期内的用量；重试沿用同一操作及幂等键。</p><Operations rows={data.operations.filter((o: Row) => o.kind === 'USAGE')} busy={busy} retry={id => action(`operations/${id}/retry`)} detail={setDetail} /></>}
      {tab === '优惠券' && <Table headings={['优惠码', '折扣', '兑换上限', '到期时间', '状态']} rows={data.coupons.map((c: Row) => [c.code, `${c.percentOff}% off · 首次账单`, String(c.timesRedeemed ?? 0) + ' / ' + c.maxRedemptions, new Date(c.expiresAt).toLocaleString(), <Status key="status" value={c.status} />])} />}
      {tab === '账单与退款' && <><Table headings={['账单', '金额', '已付 / 已退', '账单状态', '支付状态', '操作']} rows={data.invoices.map((i: Row) => [i.number ?? i.externalId, money(i.total, i.currency), `${money(i.amountPaid, i.currency)} / ${money(i.amountRefunded, i.currency)}`, <Status key="s" value={i.status} />, <Status key="p" value={i.paymentStatus} />, <div key="invoice-actions" className="flex gap-2"><Button size="sm" variant="ghost" onClick={()=>setDetail(i)}>明细</Button><Button key="refund" size="sm" variant="secondary" disabled={busy || i.status !== 'paid' || i.amountPaid <= i.amountRefunded} onClick={() => open('refund', i)}>发起退款</Button></div>])} /><div className="p-5 border-t border-slate-100 text-sm font-semibold">退款操作</div><Operations rows={data.operations.filter((o: Row) => o.kind === 'REFUND')} busy={busy} retry={id => action(`operations/${id}/retry`)} detail={setDetail} /></>}
      {tab === '恢复与告警' && <BillingRecovery key={orgId} operations={data.operations} refresh={refresh}/>}
      {tab === '事件与对账' && <><Operations rows={data.operations} busy={busy} retry={id => action(`operations/${id}/retry`)} detail={setDetail} /><div className="p-5 border-t border-slate-100 text-sm font-semibold">已验签并处理的渠道事件</div><Table headings={['事件 ID', '渠道', '类型', '处理结果', '接收时间']} rows={data.events.map((e: Row) => [e.eventId, e.provider, e.type, e.processed ? '已提交事务' : '未应用', new Date(e.createdAt).toLocaleString()])} /></>}
    </Card>}
    <Modal open={modal !== null} onClose={() => !busy && setModal(null)} title={modal === 'plan' ? (editId ? '编辑套餐草稿' : '新建套餐版本') : modal === 'coupon' ? '创建优惠券' : modal === 'usage' ? '登记客户用量' : modal === 'checkout' ? '创建客户订阅链接' : '发起账单退款'} wide={modal === 'plan'}>
      <form onSubmit={submit} className="space-y-4">
        {modal === 'plan' ? <><p className="text-xs text-slate-500">金额输入单位为分。人民币固定期限套餐可供直连支付；经 Stripe 收款时需填写并校验对应 Price。</p><div className="grid grid-cols-2 gap-4"><Field label="购买方式"><Select value={plan.purchaseMode} onChange={e=>setPlan({...plan,purchaseMode:e.target.value,pricingMode:'FIXED',trialDays:0,meters:[],stripeMonthlyPriceId:'',stripeYearlyPriceId:'',stripeMeteredPriceId:'',stripeTermPriceId:'',meterEventName:'',usageUnitAmount:0})}><option value="RECURRING">月 / 年订阅（自动续费）</option><option value="FIXED_TERM">固定期限（一次付清，不续费）</option></Select></Field>{plan.purchaseMode==='FIXED_TERM'&&<><Field label="有效天数（1–1095天）"><Input type="number" min={1} max={1095} required value={plan.termDays} onChange={e=>setPlan({...plan,termDays:Number(e.target.value)})}/></Field><Field label="一次性金额（分）"><Input type="number" min={1} required value={plan.termMinor} onChange={e=>setPlan({...plan,termMinor:Number(e.target.value)})}/></Field><Field label="Stripe 一次性 Price ID"><Input value={plan.stripeTermPriceId} onChange={e=>setPlan({...plan,stripeTermPriceId:e.target.value})}/></Field><p className="text-xs text-slate-500 col-span-2">付款确认后起算，到期结束；有效期内不能重复购买。每席位计价时，金额乘以购买席位数。不支持永久买断。</p></>}{(['code', 'name', 'monthlyMinor', 'yearlyMinor', 'seatsIncluded', 'aiCredits', 'maxProjects', 'storageGb', 'stripeMonthlyPriceId', 'stripeYearlyPriceId', 'stripeMeteredPriceId', 'meterEventName', 'usageUnitAmount'] as const).filter(key=>plan.purchaseMode!=='FIXED_TERM'||!['monthlyMinor','yearlyMinor','stripeMonthlyPriceId','stripeYearlyPriceId','stripeMeteredPriceId','meterEventName','usageUnitAmount'].includes(key)).map(key => <Field key={key} label={({ code: '版本编码（如 PRO_V2）', name: '套餐名称', monthlyMinor: '月付金额（分）', yearlyMinor: '年付金额（分）', seatsIncluded: '包含席位', aiCredits: 'AI tokens 配额', maxProjects: '项目上限', storageGb: '存储 GB', stripeMonthlyPriceId: 'Stripe 月付 Price ID', stripeYearlyPriceId: 'Stripe 年付 Price ID', stripeMeteredPriceId: 'Stripe 按量 Price ID', meterEventName: 'Meter 事件名称', usageUnitAmount: '每单位单价（分）' })[key]}><Input disabled={key === 'code' && !!editId} required={['code', 'name'].includes(key)} type={typeof plan[key] === 'number' ? 'number' : 'text'} min={0} value={plan[key]} onChange={e => setPlan({ ...plan, [key]: typeof plan[key] === 'number' ? Number(e.target.value) : e.target.value })} /></Field>)}<Field label="币种"><Select value={plan.currency} onChange={e => setPlan({ ...plan, currency: e.target.value })}><option value="usd">USD</option><option value="cny">CNY</option><option value="eur">EUR</option></Select></Field><Field label="审计权益"><Select value={String(plan.features.audit)} onChange={e => setPlan({ ...plan, features: { ...plan.features, audit: e.target.value === 'true' } })}><option value="true">开启</option><option value="false">关闭</option></Select></Field></div><div className="grid grid-cols-2 gap-4 border-t pt-4"><Field label="试用天数（每组织一次）"><Input disabled={plan.purchaseMode==='FIXED_TERM'} type="number" min={0} max={30} value={plan.trialDays} onChange={e=>setPlan({...plan,trialDays:Number(e.target.value)})}/></Field><Field label="固定价格计价单位"><Select value={String(plan.seatBased)} onChange={e=>setPlan({...plan,seatBased:e.target.value==='true'})}><option value="false">每组织固定价</option><option value="true">每购买席位单价</option></Select></Field><Field label="计价模式"><Select disabled={plan.purchaseMode==='FIXED_TERM'} value={plan.pricingMode} onChange={e=>setPlan({...plan,pricingMode:e.target.value})}><option value="FIXED">固定订阅（兼容旧单Meter）</option><option value="MIXED">订阅费 + 多维按量</option><option value="METERED">纯按量（月付，无固定Price）</option></Select></Field></div>{plan.purchaseMode!=='FIXED_TERM'&&<MeterEditor value={plan.meters} onChange={meters=>setPlan({...plan,meters})}/>}<BenefitEditor definitions={definitions} value={plan.benefits} onChange={benefits => setPlan({ ...plan, benefits })} /></> : <>
          <p className="text-sm text-slate-600">客户：{orgName}{modal === 'refund' ? ' · 周期订阅退款不自动取消；固定期限全额退款撤销剩余权益。' : ''}</p>
          {modal === 'coupon' && <><DraftField label="优惠码" name="code" draft={draft} setDraft={setDraft} /><DraftField label="折扣百分比（1–100）" name="percentOff" type="number" draft={draft} setDraft={setDraft} /><DraftField label="最大兑换次数" name="maxRedemptions" type="number" draft={draft} setDraft={setDraft} /><DraftField label="过期时间（UTC）" name="expiresAt" type="datetime-local" draft={draft} setDraft={setDraft} /></>}
          {modal === 'usage' && <><DraftField label="用量（正整数）" name="quantity" type="number" draft={draft} setDraft={setDraft} /><DraftField label="发生时间（UTC）" name="occurredAt" type="datetime-local" draft={draft} setDraft={setDraft} /></>}
          {modal === 'refund' && <><DraftField label="退款金额（分，币种同账单）" name="amount" type="number" draft={draft} setDraft={setDraft} /><Field label="退款原因"><Select value={draft.reason} onChange={e => setDraft({ ...draft, reason: e.target.value })}><option value="requested_by_customer">客户申请</option><option value="duplicate">重复扣款</option><option value="fraudulent">欺诈</option></Select></Field></>}
          {modal === 'checkout' && <><Field label="已发布套餐"><Select required value={draft.planCode} onChange={e => setDraft({ ...draft, planCode: e.target.value, interval: plans.find(p=>p.code===e.target.value)?.purchaseMode==='FIXED_TERM'?'fixed_term':'monthly' })}><option value="">请选择</option>{plans.filter(p => p.publication === 'PUBLISHED').map(p => <option key={p.id} value={p.code}>{p.name} · {p.code}</option>)}</Select></Field><Field label="Stripe付款方式"><Select value={draft.paymentMethod??'card'} onChange={e=>setDraft({...draft,paymentMethod:e.target.value})}><option value="card">银行卡</option>{plans.find(p=>p.code===draft.planCode)?.purchaseMode==='FIXED_TERM'&&<><option value="wechat_pay">微信支付（经Stripe）</option><option value="alipay">支付宝（经Stripe）</option></>}</Select></Field><DraftField label="购买席位（非席位套餐填1）" name="seats" type="number" draft={draft} setDraft={setDraft}/><Field label="周期"><Select value={draft.interval} onChange={e => setDraft({ ...draft, interval: e.target.value })}>{plans.find(p=>p.code===draft.planCode)?.purchaseMode==='FIXED_TERM'?<option value="fixed_term">一次付款 · {plans.find(p=>p.code===draft.planCode)?.termDays}天 · 不续费</option>:<><option value="monthly">月付</option><option value="yearly">年付</option></>}</Select></Field></>}
          {modal !== 'checkout' && <DraftField label="业务幂等键（失败时请保留）" name="key" draft={draft} setDraft={setDraft} />}
        </>}
        {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
        <div className="flex justify-end gap-2 pt-2"><Button type="button" variant="secondary" disabled={busy} onClick={() => setModal(null)}>取消</Button><Button disabled={busy}>{busy ? '处理中…' : modal === 'plan' ? '保存草稿' : '确认提交'}</Button></div>
      </form>
    </Modal>
    <Modal open={detail !== null} onClose={() => setDetail(null)} title="计费记录详情" wide><pre className="text-xs bg-slate-50 p-4 rounded-lg overflow-auto whitespace-pre-wrap">{JSON.stringify(detail, null, 2)}</pre>{detail?.checkoutUrl && <a className="block mt-4 text-blue-600 underline" href={detail.checkoutUrl} target="_blank" rel="noreferrer">打开 Stripe 托管收银台</a>}{detail?.portalUrl && <a className="block mt-4 text-blue-600 underline" href={detail.portalUrl} target="_blank" rel="noreferrer">打开Stripe订阅管理</a>}</Modal>
  </div>;
}
function DraftField({ label, name, draft, setDraft, type = 'text' }: { label: string; name: string; draft: Row; setDraft: (v: Row) => void; type?: string }) { return <Field label={label}><Input required type={type} min={type === 'number' ? 1 : undefined} value={draft[name] ?? ''} onChange={e => setDraft({ ...draft, [name]: e.target.value })} /></Field>; }
function Status({ value }: { value: string }) { return <Badge tone={['PUBLISHED', 'SUCCEEDED', 'ACTIVE', 'paid'].includes(value) ? 'green' : ['UNKNOWN', 'FAILED', 'PAST_DUE', 'failed'].includes(value) ? 'red' : 'slate'}>{label[value] ?? value}</Badge>; }
function Stat({ icon, name, value, hint }: { icon: React.ReactNode; name: string; value: string; hint: string }) { return <Card className="p-5"><div className="flex justify-between text-sm text-slate-500">{name}<span className="text-blue-600">{icon}</span></div><div className="text-3xl font-semibold text-slate-900 my-3">{value}</div><p className="text-xs text-slate-400">{hint}</p></Card>; }
function Table({ headings, rows }: { headings: string[]; rows: React.ReactNode[][] }) { return rows.length ? <div className="overflow-x-auto"><table className="w-full text-sm text-left"><thead className="bg-slate-50 text-xs text-slate-500"><tr>{headings.map(h => <th className="px-5 py-3 font-medium whitespace-nowrap" key={h}>{h}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{rows.map((row, i) => <tr key={i} className="hover:bg-slate-50/60">{row.map((cell, j) => <td key={j} className="px-5 py-4 text-slate-600">{cell}</td>)}</tr>)}</tbody></table></div> : <div className="p-6"><Empty text="暂无记录。完成配置或同步渠道状态后显示数据。" /></div>; }
function Operations({ rows, busy, retry, detail }: { rows: Row[]; busy: boolean; retry: (id: string) => void; detail: (row: Row) => void }) { return <Table headings={['业务幂等键', '类型', '状态', '时间', '操作']} rows={rows.map(o => [o.key, o.kind, <Status key="s" value={o.status} />, new Date(o.createdAt).toLocaleString(), <div key="a" className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => detail(o)}>详情</Button>{['USAGE','REFUND','COUPON'].includes(o.kind) && ['PENDING', 'UNKNOWN'].includes(o.status) && <Button size="sm" disabled={busy} variant="secondary" onClick={() => retry(o.id)}>重试 / 同步原操作</Button>}</div>])} />; }
