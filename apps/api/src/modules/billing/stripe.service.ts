import { ChannelConfigService } from './channel-config.service';
import { Optional } from '@nestjs/common';
import { FixedTermBillingService } from './fixed-term.service';
import { queueBillingEmail } from './billing-email';
import { raiseBillingAlert } from './billing-alert';
import { metersOf } from './pricing';
import { CheckoutCoordinator } from './checkout-coordinator.service';
import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService, BusinessType } from '../audit/audit.service';

@Injectable()
export class StripeBillingService {
  private setting<T=any>(name:string,fallback?:T):T { return this.channelConfig ? this.channelConfig.get<T>(name,fallback) : (fallback===undefined?this.config.get<T>(name):this.config.get<T>(name,fallback)) as T; }
  constructor(private readonly config: ConfigService, private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly checkouts: CheckoutCoordinator = new CheckoutCoordinator(prisma), @Optional() private readonly channelConfig?: ChannelConfigService) {}

  configuration() {
    const key = this.setting<string>('STRIPE_SECRET_KEY', '');
    return { enabled: !!(key && this.setting('STRIPE_WEBHOOK_SECRET')), currency: this.setting('BILLING_CURRENCY', 'CNY'), mode: key.startsWith('sk_live_') || key.startsWith('rk_live_') ? 'live' : 'test', sandboxEnabled: this.setting('BILLING_MODE', process.env.NODE_ENV === 'production' ? 'stripe' : 'sandbox') === 'sandbox' };
  }
  client() {
    const key = this.setting<string>('STRIPE_SECRET_KEY');
    if ((key?.startsWith('sk_live_') || key?.startsWith('rk_live_')) && this.setting('ALLOW_LIVE_BILLING') !== 'true') throw new ServiceUnavailableException('新工程默认禁止真实扣款，请使用独立 Stripe 测试配置');
    if (!key) throw new ServiceUnavailableException({ code: 'STRIPE_NOT_CONFIGURED', message: 'Stripe 尚未配置' });
    return new Stripe(key, { timeout: 10000, maxNetworkRetries: 1 });
  }
  webUrl() { return this.setting<string>('WEB_URL', 'http://localhost:3000').replace(/\/$/, ''); }
  prices(): Record<string, { monthly?: string; yearly?: string }> {
    try { return JSON.parse((this.setting<string>('STRIPE_PRICE_MAP') || '{}')); }
    catch { throw new ServiceUnavailableException('STRIPE_PRICE_MAP 配置无效'); }
  }

  async checkout(orgId: string, planCode: string, interval: 'monthly' | 'yearly' | 'fixed_term', seats = 1, actor?: {id:string;traceId:string}, paymentMethod: 'card'|'alipay'|'wechat_pay' = 'card') {
    if (!this.configuration().enabled) throw new ServiceUnavailableException('Stripe 收款与 Webhook 配置未就绪');
    if(!['card','alipay','wechat_pay'].includes(paymentMethod))throw new BadRequestException('不支持的付款方式');
    if(paymentMethod!=='card'&&!String(this.setting('STRIPE_WALLET_METHODS','')).split(',').includes(paymentMethod))throw new BadRequestException('该 Stripe 钱包尚未在渠道配置中启用');
    const plan = await this.prisma.plan.findUnique({ where: { code: planCode } });
    if (!plan || plan.status !== 'NORMAL' || plan.publication !== 'PUBLISHED') throw new BadRequestException('仅已发布套餐可以订阅');
    if (plan.purchaseMode === 'FIXED_TERM') {
      if(!plan.stripeTermPriceId)throw new BadRequestException('该固定期限套餐仅支持直连，尚未配置 Stripe 一次性价格');
      if (interval !== 'fixed_term') throw new BadRequestException('固定期限套餐必须使用一次付款');
      return new FixedTermBillingService(this.prisma, this.checkouts).checkout(orgId, plan, seats, this.client(), this.webUrl(), actor, paymentMethod);
    }
    if(paymentMethod!=='card')throw new BadRequestException('微信和支付宝钱包仅支持固定期限一次付款');
    if (interval === 'fixed_term') throw new BadRequestException('周期套餐不能使用一次付款');
    const price = interval === 'yearly' ? plan.stripeYearlyPriceId : plan.stripeMonthlyPriceId;
    if (!price && !(plan.pricingMode === 'METERED' && interval === 'monthly')) throw new BadRequestException({ code: 'STRIPE_PRICE_UNAVAILABLE', message: '该套餐尚未配置 Stripe 价格' });
    const stripe = this.client();

    const configuredPrice = price ? await stripe.prices.retrieve(price) : null;
    const amount = Math.round(Number(interval === 'yearly' ? plan.priceYearly : plan.priceMonthly) * 100);
    if (configuredPrice && (!configuredPrice.active || configuredPrice.unit_amount !== amount || configuredPrice.currency !== plan.currency || configuredPrice.recurring?.interval !== (interval === 'yearly' ? 'year' : 'month'))) throw new BadRequestException({code:'STRIPE_PRICE_MISMATCH',message:'Stripe 价格、币种或周期与本地套餐不一致'});
    if(!Number.isSafeInteger(seats)||seats<1||seats>1000000||(!plan.seatBased&&seats!==1))throw new BadRequestException('无效购买席位数量');
    if(plan.seatBased){const active=await this.prisma.withOrg(orgId,tx=>tx.membership.count({where:{organizationId:orgId,status:'ACTIVE'}}));if(seats<active)throw new BadRequestException('购买席位不能少于有效成员数');}
    const org = await this.checkouts.reserve(orgId, 'stripe', `${planCode}:${interval}${plan.seatBased?':'+seats:''}`);
    if (org.checkoutUrl) return {url:org.checkoutUrl,sessionId:org.checkoutSessionId,trialDaysApplied:org.trialCheckoutAttemptId===org.checkoutAttemptId?(plan.trialDays??0):0,seats:plan.seatBased?seats:plan.seatsIncluded};
    const customerId = org.stripeCustomerId ?? (await stripe.customers.create({name:org.name,metadata:{organizationId:orgId}},{idempotencyKey:`teamspace:customer:${orgId}`})).id;
    await this.prisma.withOrg(orgId,tx=>tx.organization.update({where:{id:orgId},data:{stripeCustomerId:customerId}}));
    let trialDays=0;
    if(plan.trialDays>0){trialDays=await this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const current=await tx.organization.findUniqueOrThrow({where:{id:orgId}});
      if(current.trialCheckoutAttemptId===org.checkoutAttemptId)return plan.trialDays;
      if(current.trialClaimedAt)return 0;
      await tx.organization.update({where:{id:orgId},data:{trialClaimedAt:new Date(),trialCheckoutAttemptId:org.checkoutAttemptId}});return plan.trialDays;
    });}
    const lineItems: Stripe.Checkout.SessionCreateParams.LineItem[]=[...(price?[{price,quantity:plan.seatBased?seats:1}]:[]),...metersOf(plan).map(m=>({price:m.priceId}))];
    // Standard Billing is authoritative here; do not inherit an account-level
    // Managed Payments (merchant of record) default. The pinned SDK predates this field.
    const billingOptions = { managed_payments: { enabled: false } };
    const session = await stripe.checkout.sessions.create({...billingOptions,customer:customerId,mode:'subscription',line_items:lineItems,allow_promotion_codes:true,client_reference_id:orgId,metadata:{organizationId:orgId},subscription_data:{metadata:{organizationId:orgId},...(trialDays?{trial_period_days:trialDays,trial_settings:{end_behavior:{missing_payment_method:'cancel' as const}}}:{})},success_url:this.webUrl()+'/payment-return?result=returned',cancel_url:this.webUrl()+'/payment-return?result=canceled'}, {idempotencyKey:`teamspace:checkout:${org.checkoutAttemptId}`});
    if (!session.url) throw new ServiceUnavailableException('Stripe 未返回收银台地址');
    await this.prisma.withOrg(orgId,tx=>tx.organization.update({where:{id:orgId},data:{checkoutSessionId:session.id,checkoutUrl:session.url,checkoutExpiresAt:new Date(session.expires_at*1000)}}));
    return {url:session.url,sessionId:session.id,trialDaysApplied:trialDays,seats:plan.seatBased?seats:plan.seatsIncluded};
  }

  async resolveOrganization(event: Stripe.Event) {
    if (event.livemode !== (this.configuration().mode === 'live')) throw new BadRequestException('Stripe 环境不匹配');
    const supported = ['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted', 'customer.subscription.trial_will_end', 'invoice.paid', 'invoice.payment_failed', 'checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired', 'invoice.updated', 'invoice.voided', 'invoice.marked_uncollectible', 'refund.created', 'refund.updated', 'refund.failed', 'charge.refunded'];
    if (!supported.includes(event.type)) return null;
    const obj = event.data.object as unknown as { customer?: string | { id: string } };
    let customerId = typeof obj.customer === 'string' ? obj.customer : obj.customer?.id;
    if (!customerId && event.type.startsWith('refund.')) {
      const chargeRef = (event.data.object as Stripe.Refund).charge;
      const chargeId = typeof chargeRef === 'string' ? chargeRef : chargeRef?.id;
      if (chargeId) { const charge = await this.client().charges.retrieve(chargeId); customerId = typeof charge.customer === 'string' ? charge.customer : charge.customer?.id; }
    }
    if (!customerId) return null;
    const org = await this.prisma.withBillingMaintenance(tx => tx.organization.findUnique({ where: { stripeCustomerId: customerId } }));
    if (!org) throw new BadRequestException({ code: 'STRIPE_CUSTOMER_UNMAPPED', message: '客户尚未映射组织，请稍后重试' });
    return org;
  }

  async handle(event: Stripe.Event) {
    const org = await this.resolveOrganization(event);
    return org ? this.sync(org.id, org.stripeCustomerId!, event) : {received:true,ignored:true};
  }

  async reconcile(orgId: string) {
    const org = await this.prisma.withOrg(orgId, tx => tx.organization.findUniqueOrThrow({ where: { id: orgId } }));
    if (!org.stripeCustomerId) throw new BadRequestException('组织尚未关联 Stripe');
    return this.sync(orgId, org.stripeCustomerId);
  }

  private async sync(orgId: string, customerId: string, event?: Stripe.Event) {
    return this.prisma.withOrg(orgId, async tx => {
      // Serialize reconciliation and retrieve CURRENT provider state; event payload ordering is not authoritative.
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      if (event && await tx.billingEvent.findUnique({ where: { provider_eventId: { provider: 'stripe', eventId: event.id } } })) return { duplicate: true };
      const subscriptions = await this.client().subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
      if (subscriptions.has_more) throw new ConflictException('订阅过多，需人工核对');
      const candidates = subscriptions.data.filter(s => ['active', 'trialing', 'past_due', 'unpaid', 'paused'].includes(s.status));
      if (candidates.length > 1) throw new ConflictException({ code: 'MULTIPLE_SUBSCRIPTIONS', message: '发现多个订阅，需人工核对' });
      const fixed = await new FixedTermBillingService(this.prisma, this.checkouts).sync(tx, orgId, customerId, this.client(), event);
      if (fixed) {
        if (candidates.length) throw new ConflictException('固定期限与周期订阅冲突，需人工核对');
        await this.syncInvoices(tx, orgId, customerId);
        if (event) await tx.billingEvent.create({data:{organizationId:orgId,provider:'stripe',eventId:event.id,type:event.type,payload:{subscriptionId:fixed.externalId,status:'ACTIVE',planCode:fixed.plan.code},processed:true}});
        await this.audit.record(tx,{organizationId:orgId,actorId:null,title:'固定期限付款对账',mandatory:true,businessType:BusinessType.UPDATE,action:'billing:fixed_term_sync',resourceType:'Subscription',resourceId:fixed.id,after:{status:'ACTIVE',planCode:fixed.plan.code,endsAt:fixed.currentPeriodEnd},traceId:event?.id??'billing:reconcile'});
        return {received:true,status:'ACTIVE',planCode:fixed.plan.code};
      }
      let resetUsage = false;
      const current = candidates[0] ?? subscriptions.data.sort((a,b) => b.created-a.created)[0];
      let plan = await tx.plan.findUniqueOrThrow({ where: { code: 'FREE' } });
      let status: 'ACTIVE' | 'PAST_DUE' | 'CANCELED' = 'CANCELED';
      if (current) {
        const priceId = current.items.data[0]?.price.id;
        const fixedItem = current.items.data.find(i => i.price.recurring?.usage_type !== 'metered') ?? current.items.data[0];
        const mapped = await tx.plan.findFirst({ where: { OR: [{ stripeMonthlyPriceId: fixedItem?.price.id }, { stripeYearlyPriceId: fixedItem?.price.id }] } });
        const meteredPlan = mapped ? null : (await tx.plan.findMany({where:{pricingMode:'METERED',publication:{in:['PUBLISHED','ARCHIVED']}}})).find(p=>metersOf(p).some(m=>current.items.data.some(i=>i.price.id===m.priceId)));
        const code = mapped?.code ?? meteredPlan?.code ?? Object.entries(this.prices()).find(([, values]) => Object.values(values).includes(priceId))?.[0];
        const paidAccess = current.status === 'active' || current.status === 'trialing';
        if ((paidAccess || current.status === 'past_due') && !code) throw new BadRequestException('Stripe 价格没有本地套餐映射');
        status = paidAccess ? 'ACTIVE' : current.status === 'past_due' ? 'PAST_DUE' : 'CANCELED';
        if (paidAccess) plan = await tx.plan.findUniqueOrThrow({ where: { code: code! } });
        const item = fixedItem;
        const previous = await tx.subscription.findFirst({ where: { organizationId: orgId, externalId: current.id } });
        resetUsage = !!previous && previous.currentPeriodStart.getTime() < item.current_period_start * 1000;
        const data = { organizationId: orgId, planId: code ? (await tx.plan.findUniqueOrThrow({ where: { code } })).id : plan.id, provider: 'stripe', status, seats: plan.seatBased ? (fixedItem?.quantity ?? 1) : 1, providerStatus: current.status, trialEnd: current.trial_end ? new Date(current.trial_end*1000) : null, cancelAtPeriodEnd: current.cancel_at_period_end, currentPeriodStart: new Date(item.current_period_start * 1000), currentPeriodEnd: new Date(item.current_period_end * 1000) };
        await tx.subscription.updateMany({ where: { organizationId: orgId, provider: 'stripe', externalId: { not: current.id }, status: { in: ['ACTIVE','PAST_DUE'] } }, data: { status: 'CANCELED' } });
        // SQL NULL does not match `not`; sandbox records are canceled separately.
        await tx.subscription.updateMany({ where: { organizationId: orgId, provider: 'sandbox', status: { in: ['ACTIVE','PAST_DUE'] } }, data: { status: 'CANCELED' } });
        await tx.subscription.upsert({ where: { externalId: current.id }, create: { ...data, externalId: current.id }, update: data });
      }
      const other = await tx.subscription.findFirst({where:{organizationId:orgId,provider:{in:['paypal','wechat_fixed_term','alipay_fixed_term']},status:{in:['ACTIVE','PAST_DUE']}}});
      if (other) {
        if (status === 'ACTIVE') throw new ConflictException('PayPal 已存在有效订阅，需人工核对跨渠道订阅');
        if (event) await tx.billingEvent.create({data:{organizationId:orgId,provider:'stripe',eventId:event.id,type:event.type,payload:{ignored:'other-provider-active'},processed:true}});
        return {received:true,ignored:true};
      }
      if(event?.type==='customer.subscription.trial_will_end'&&current?.trial_end){
        const key=`trial-ending:${current.id}:${current.trial_end}`;
        const prior=await tx.billingOperation.findUnique({where:{organizationId_key:{organizationId:orgId,key}}});
        if(!prior){await tx.billingOperation.create({data:{organizationId:orgId,key,kind:'DUNNING',fingerprint:key,payload:{subscriptionId:current.id,trialEnd:current.trial_end},status:'SUBMITTED',result:{state:'TRIAL_ENDING'}}});await tx.notice.create({data:{organizationId:orgId,title:'试用即将结束',type:'NOTICE',content:'请检查支付方式。试用到期时间为 '+new Date(current.trial_end*1000).toISOString()}});}
      }
      const changes=await tx.billingOperation.findMany({where:{organizationId:orgId,kind:'CHANGE',status:{in:['SUBMITTED','UNKNOWN']}}});
      for(const change of changes){
        const payload=change.payload as any, result=change.result as any;
        if(current?.id!==payload.subscriptionId)continue;
        if(status==='ACTIVE'&&current.items.data.some(i=>i.price.id===payload.price&&i.quantity===payload.quantity))await tx.billingOperation.updateMany({where:{id:change.id,organizationId:orgId},data:{status:'SUCCEEDED',leaseToken:null,leaseUntil:null,error:null,result:{state:'APPLIED',subscriptionId:current.id}}});
        else if(result?.state==='SCHEDULED'&&!current.schedule)await tx.billingOperation.updateMany({where:{id:change.id,organizationId:orgId},data:{status:payload.periodEnd*1000>Date.now()?'CANCELED':'FAILED',error:payload.periodEnd*1000>Date.now()?null:'REVIEW_REQUIRED：到期计划未应用',result:{state:payload.periodEnd*1000>Date.now()?'SCHEDULE_CANCELED':'SCHEDULE_NOT_APPLIED'}}});
        else if(result?.state==='PAYMENT_PENDING'&&result.pendingExpiresAt&&result.pendingExpiresAt*1000<=Date.now()&&!current.pending_update)await tx.billingOperation.updateMany({where:{id:change.id,organizationId:orgId},data:{status:'FAILED',result:{state:'PAYMENT_NOT_APPLIED'},error:'差额付款窗口已结束，原权益保留'}});
      }
      await this.syncInvoices(tx, orgId, customerId);
      const before = await tx.entitlement.findUnique({ where: { organizationId: orgId } });
      const entitlement = { planId: plan.id, seatsIncluded: plan.seatBased && current && status==='ACTIVE' ? (current.items.data.find(i=>i.price.recurring?.usage_type!=='metered')?.quantity ?? 1) : plan.seatsIncluded, aiCreditsTotal: plan.aiCredits, maxProjects: plan.maxProjects, storageGb: plan.storageGb, features: plan.features as Prisma.InputJsonValue };
      await tx.entitlement.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, ...entitlement }, update: { ...entitlement, ...(resetUsage ? { aiCreditsUsed: 0 } : {}) } });
      await tx.organization.update({ where: { id: orgId }, data: { planId: plan.id, ...(current && status === 'ACTIVE' ? {checkoutAttemptId:null,checkoutProvider:null,checkoutUrl:null,checkoutExpiresAt:null}: {}) } });
      if (event) await tx.billingEvent.create({ data: { organizationId: orgId, provider: 'stripe', eventId: event.id, type: event.type, payload: { subscriptionId: current?.id ?? null, status, planCode: plan.code }, processed: true } });
      await this.audit.record(tx, { organizationId: orgId, actorId: null, title: 'Stripe 订阅对账', mandatory: true, businessType: BusinessType.UPDATE, action: 'billing:stripe_sync', resourceType: 'Subscription', resourceId: current?.id, before, after: { status, planCode: plan.code }, traceId: event?.id ?? 'billing:reconcile' });
      return { received: true, status, planCode: plan.code };
    });
  }
  private async syncInvoices(tx: Prisma.TransactionClient, orgId: string, customerId: string) {
    const stripe = this.client();
    // Pagination is required: an old invoice can be refunded long after it leaves the newest page.
    for await (const invoice of stripe.invoices.list({ customer: customerId, limit: 100 })) {
      let refunded = 0;
      if (invoice.status === 'paid' && invoice.amount_paid > 0) {
        const payments = await stripe.invoicePayments.list({ invoice: invoice.id, limit: 100 });
        if (payments.has_more) throw new ConflictException('账单付款过多，请人工核对');
        for (const payment of payments.data) {
          const pi = payment.payment.payment_intent;
          const piId = typeof pi === 'string' ? pi : pi?.id;
          if (payment.status !== 'paid' || !piId) continue;
          const intent = await stripe.paymentIntents.retrieve(piId, { expand: ['latest_charge'] });
          const charge = intent.latest_charge;
          if (charge && typeof charge !== 'string') {
            // Only terminal successful refunds count as money returned, including external refunds.
            {
              for await (const remote of stripe.refunds.list({ payment_intent: piId, limit: 100 })) {
                if(remote.status==='succeeded')refunded+=remote.amount;
                const operationId = remote.metadata?.billingOperationId;
                if (!operationId || remote.metadata?.organizationId !== orgId) continue;
                await tx.billingOperation.updateMany({ where: { id: operationId, organizationId: orgId, kind: 'REFUND' }, data: { externalId: remote.id, status: remote.status === 'succeeded' ? 'SUCCEEDED' : remote.status === 'failed' ? 'FAILED' : remote.status === 'canceled' ? 'CANCELED' : 'PENDING', result: { refundId: remote.id, status: remote.status, amount: remote.amount, currency: remote.currency }, error: null } });
              }
            }
          }
        }
      }
      const lines: unknown[]=[];
      if(invoice.lines?.has_more){for await(const line of stripe.invoices.listLineItems(invoice.id,{limit:100}))lines.push({id:line.id,description:line.description,amount:line.amount,currency:line.currency,quantity:line.quantity,period:line.period});}
      else for(const line of invoice.lines?.data??[])lines.push({id:line.id,description:line.description,amount:line.amount,currency:line.currency,quantity:line.quantity,period:line.period});
      const data = { details:lines as Prisma.InputJsonValue,invoicePdf:invoice.invoice_pdf??null,dueAt:invoice.due_date?new Date(invoice.due_date*1000):null,attemptCount:invoice.attempt_count??0,nextPaymentAt:invoice.next_payment_attempt?new Date(invoice.next_payment_attempt*1000):null,organizationId: orgId, number: invoice.number, currency: invoice.currency, subtotal: invoice.subtotal, total: invoice.total, amountPaid: invoice.amount_paid, amountDue: invoice.amount_due, amountRefunded: refunded, status: invoice.status ?? 'draft', paymentStatus: refunded >= invoice.amount_paid && refunded > 0 ? 'refunded' : refunded > 0 ? 'partially_refunded' : invoice.status === 'paid' ? 'paid' : invoice.status === 'uncollectible' ? 'failed' : 'unpaid', hostedUrl: invoice.hosted_invoice_url, createdAt: new Date(invoice.created * 1000) };
      await tx.billingInvoice.upsert({ where: { externalId: invoice.id }, create: { ...data, externalId: invoice.id }, update: data });
      const caseKey=`dunning:${invoice.id}`;
      const existing=await tx.billingOperation.findUnique({where:{organizationId_key:{organizationId:orgId,key:caseKey}}});
      if(invoice.status==='open'&&invoice.amount_due>0&&(invoice.attempt_count??0)>0){
        const payload={invoiceId:invoice.id,amountDue:invoice.amount_due,currency:invoice.currency,attemptCount:invoice.attempt_count,nextPaymentAttempt:invoice.next_payment_attempt??null,hostedUrl:invoice.hosted_invoice_url};
        await tx.billingOperation.upsert({where:{organizationId_key:{organizationId:orgId,key:caseKey}},create:{organizationId:orgId,key:caseKey,kind:'DUNNING',fingerprint:invoice.id,payload,status:'PENDING'},update:{payload,status:'PENDING'}});
        await queueBillingEmail(tx,orgId,invoice.id,'PAYMENT_FAILED');
        if(!existing||existing.status!=='PENDING')await tx.notice.create({data:{organizationId:orgId,title:'订阅付款失败，请更新支付方式',type:'NOTICE',content:'账单 '+(invoice.number??invoice.id)+' 未支付。请通过计费管理员提供的托管支付或Portal入口处理。渠道将按已配置策略重试。'}});
      }else if(existing&&existing.status==='PENDING'&&['paid','void','uncollectible'].includes(invoice.status??'')){
        await tx.billingOperation.update({where:{id:existing.id},data:{status:invoice.status==='paid'?'SUCCEEDED':'CANCELED',result:{state:invoice.status==='paid'?'RECOVERED':invoice.status}}});
        if(invoice.status==='paid')await tx.notice.create({data:{organizationId:orgId,title:'订阅付款已恢复',type:'NOTICE',content:'账单 '+(invoice.number??invoice.id)+' 已由支付渠道确认支付。'}});
        if(invoice.status==='paid')await queueBillingEmail(tx,orgId,invoice.id,'PAYMENT_RECOVERED');
      }

    }
    const coupons = await tx.billingCoupon.findMany({ where: { organizationId: orgId, externalId: { not: null } } });
    for (const coupon of coupons) {
      const promotion = await stripe.promotionCodes.retrieve(coupon.externalId!);
      const status = promotion.active ? 'ACTIVE' : promotion.expires_at && promotion.expires_at * 1000 <= Date.now() ? 'EXPIRED' : promotion.max_redemptions && promotion.times_redeemed >= promotion.max_redemptions ? 'DEPLETED' : 'INACTIVE';
      await tx.billingCoupon.updateMany({ where: { id: coupon.id, organizationId: orgId }, data: { status, timesRedeemed: promotion.times_redeemed } });
    }
    // A card refund can initially succeed and later fail; refunded balance can return to zero.
    const pending = await tx.billingOperation.findMany({ where: { organizationId: orgId, kind: 'REFUND', status: { in: ['PENDING', 'UNKNOWN', 'SUCCEEDED', 'FAILED'] }, externalId: { not: null } } });
    for (const op of pending) {
      const remote = await stripe.refunds.retrieve(op.externalId!);
      await tx.billingOperation.update({ where: { id: op.id, organizationId: orgId }, data: { status: remote.status === 'succeeded' ? 'SUCCEEDED' : remote.status === 'failed' ? 'FAILED' : remote.status === 'canceled' ? 'CANCELED' : 'PENDING', result: { refundId: remote.id, status: remote.status, amount: remote.amount, currency: remote.currency } } });
      if(remote.status==='failed')await raiseBillingAlert(tx,orgId,op.id,'REFUND_FAILED');
    }
  }}
