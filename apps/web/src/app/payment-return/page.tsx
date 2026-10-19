import Link from 'next/link';
export default function PaymentReturn() {
  return <main className="min-h-screen bg-slate-50 flex items-center justify-center p-6"><div className="max-w-lg bg-white rounded-2xl border border-slate-200 p-10"><p className="text-blue-600 text-sm font-semibold">Billing Platform</p><h1 className="text-2xl font-semibold text-slate-900 mt-4">已从支付平台返回</h1><p className="text-sm text-slate-600 leading-7 mt-4">返回此页面不代表支付已完成。订阅、付款及退款结果将由支付平台通知同步，管理员可在客户账单中核对最新状态。</p><Link className="inline-block mt-6 text-blue-600 underline" href="/login">管理员登录</Link></div></main>;
}
