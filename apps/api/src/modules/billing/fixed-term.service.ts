import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Plan, Prisma } from '@prisma/client';
import Stripe from 'stripe';
import { PrismaService, TxClient } from '../../prisma/prisma.service';
import { CheckoutCoordinator } from './checkout-coordinator.service';
import { validatePricing } from './pricing';

const idOf = (v: any): string | undefined => typeof v === 'string' ? v : v?.id;

/** A paid one-time Checkout grants one finite window; it never creates a Stripe subscription. */
export class FixedTermBillingService {
  constructor(private readonly prisma: PrismaService, private readonly checkouts: CheckoutCoordinator) {}

  async checkout(orgId: string, plan: Plan, seats: number, stripe: Stripe, webUrl: string, actor?: {id: string; traceId: string}, paymentMethod: 'card'|'alipay'|'wechat_pay' = 'card') {
    validatePricing(plan, true);
    if (!Number.isSafeInteger(seats) || seats < 1 || seats > 1000000 || (!plan.seatBased && seats !== 1)) throw new BadRequestException('无效购买席位数量');
    const quantity = plan.seatBased ? seats : 1;
    if (!Number.isSafeInteger(plan.termMinor * quantity) || plan.termMinor * quantity > 99999999) throw new BadRequestException('一次付款金额超过支持上限');
    const price = await stripe.prices.retrieve(plan.stripeTermPriceId!);
    if (!price.active || price.recurring || price.billing_scheme !== 'per_unit' || price.unit_amount !== plan.termMinor || price.currency !== plan.currency || price.custom_unit_amount || price.transform_quantity) throw new BadRequestException('Stripe 一次性价格与固定期限套餐不一致');
    const previous = await this.prisma.withOrg(orgId, tx => tx.organization.findUniqueOrThrow({ where: { id: orgId } }));
    if (previous.checkoutProvider === 'stripe' && previous.checkoutAttemptId && previous.checkoutSessionId && previous.checkoutExpiresAt && previous.checkoutExpiresAt <= new Date()) {
      const remote = await stripe.checkout.sessions.retrieve(previous.checkoutSessionId);
      // Local TTL is not proof of non-payment: a paid callback may be delayed.
      if (remote.status !== 'expired' || remote.payment_status === 'paid') throw new ConflictException('上次付款尚未完成对账，请先同步渠道状态');
      if (previous.checkoutPlanKey?.includes(':fixed_term:')) {
        await this.prisma.withOrg(orgId, async tx => {
          await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
          await tx.billingOperation.updateMany({ where: { organizationId: orgId, key: `fixed-term:${previous.checkoutAttemptId}`, status: { in: ['PENDING','UNKNOWN','SUBMITTED'] } }, data: { status: 'CANCELED', externalId: remote.id, result: { state: 'EXPIRED_UNPAID' } } });
          await tx.operLog.create({ data: { organizationId: orgId, actorId: actor?.id ?? null, title: '固定期限未支付会话过期', action: 'billing:fixed_term_checkout_expired', resourceType: 'Checkout', resourceId: remote.id, traceId: actor?.traceId ?? 'billing:checkout', afterValue: { state: 'EXPIRED_UNPAID' } } });
        });
      }
    }
    const org = await this.checkouts.reserve(orgId, 'stripe', `${plan.code}:fixed_term:${quantity}${paymentMethod==='card'?'':':'+paymentMethod}`);
    if (org.checkoutUrl) return { url: org.checkoutUrl, sessionId: org.checkoutSessionId, trialDaysApplied: 0, seats: plan.seatBased ? quantity : plan.seatsIncluded };
    const customer = org.stripeCustomerId ?? (await stripe.customers.create({ name: org.name, metadata: { organizationId: orgId } }, { idempotencyKey: `teamspace:customer:${orgId}` })).id;
    const operation = await this.prisma.withOrg(orgId, async tx => {
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const current = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
      if (current.checkoutAttemptId !== org.checkoutAttemptId) throw new ConflictException('支付请求已变化');
      const members = await tx.membership.count({ where: { organizationId: orgId, status: 'ACTIVE' } });
      if (members > (plan.seatBased ? quantity : plan.seatsIncluded)) throw new ConflictException('购买席位不能少于有效成员数');
      await tx.organization.update({ where: { id: orgId }, data: { stripeCustomerId: customer } });
      const key = `fixed-term:${org.checkoutAttemptId}`;
      const prior = await tx.billingOperation.findUnique({ where: { organizationId_key: { organizationId: orgId, key } } });
      if (prior) return prior;
      const payload = { planId: plan.id, priceId: plan.stripeTermPriceId!, termDays: plan.termDays, quantity, seats: plan.seatBased ? quantity : plan.seatsIncluded, amount: plan.termMinor * quantity, currency: plan.currency, customer, attemptId: org.checkoutAttemptId! };
      const op = await tx.billingOperation.create({ data: { organizationId: orgId, key, kind: 'FIXED_TERM', fingerprint: key, payload } });
      await tx.operLog.create({ data: { organizationId: orgId, actorId: actor?.id ?? null, title: '固定期限支付意图', action: 'billing:fixed_term_reserved', resourceType: 'BillingOperation', resourceId: op.id, traceId: actor?.traceId ?? key, afterValue: payload } });
      return op;
    });
    // Stripe may discard idempotency keys after 24h. Never recreate an unknown payment after that window.
    if (Date.now() - operation.createdAt.getTime() > 23 * 3600000) throw new ConflictException('支付结果需人工对账，不能重新创建付款');
    try {
      const session = await stripe.checkout.sessions.create({ ...{ managed_payments: { enabled: false } }, mode: 'payment', payment_method_types: [paymentMethod], ...(paymentMethod==='wechat_pay'?{payment_method_options:{wechat_pay:{client:'web' as const}}}:{}), customer, client_reference_id: orgId, metadata: { organizationId: orgId, fixedTermOperationId: operation.id }, payment_intent_data: { metadata: { organizationId: orgId, fixedTermOperationId: operation.id } }, invoice_creation: { enabled: true }, line_items: [{ price: plan.stripeTermPriceId!, quantity }], success_url: webUrl + '/payment-return?result=returned', cancel_url: webUrl + '/payment-return?result=canceled' }, { idempotencyKey: `billing:fixed-term:${operation.id}` });
      if (!session.url) throw new ServiceUnavailableException('Stripe 未返回收银台地址');
      await this.prisma.withOrg(orgId, async tx => {
        await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
        await tx.billingOperation.updateMany({ where: { id: operation.id, organizationId: orgId, status: { in: ['PENDING', 'UNKNOWN'] } }, data: { externalId: session.id, status: 'SUBMITTED', error: null } });
        await tx.organization.updateMany({ where: { id: orgId, checkoutAttemptId: org.checkoutAttemptId }, data: { checkoutSessionId: session.id, checkoutUrl: session.url, checkoutExpiresAt: new Date(session.expires_at * 1000) } });
      });
      return { url: session.url, sessionId: session.id, trialDaysApplied: 0, seats: plan.seatBased ? quantity : plan.seatsIncluded };
    } catch (error) {
      await this.prisma.withOrg(orgId, tx => tx.billingOperation.updateMany({ where: { id: operation.id, organizationId: orgId, status: { in: ['PENDING', 'UNKNOWN'] } }, data: { status: 'UNKNOWN', error: '支付结果未知，请重试相同意图或对账' } }));
      throw error;
    }
  }

  async sync(tx: TxClient, orgId: string, customer: string, stripe: Stripe, event?: Stripe.Event) {
    const operations = await tx.billingOperation.findMany({ where: { organizationId: orgId, kind: 'FIXED_TERM', status: { in: ['PENDING', 'UNKNOWN', 'SUBMITTED', 'SUCCEEDED'] } }, orderBy: { createdAt: 'asc' } });
    for (const op of operations) {
      const p = op.payload as any;
      const settled = op.result as any;
      if (op.status === 'SUCCEEDED' && ['CANCELED','REFUNDED'].includes(settled?.state)) continue;
      const object = event?.data.object as any;
      const sessionId = op.externalId ?? (object?.object === 'checkout.session' && object.metadata?.fixedTermOperationId === op.id ? object.id : undefined);
      if (!sessionId) continue;
      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (idOf(session.customer) !== customer || p.customer !== customer || session.mode !== 'payment' || session.metadata?.fixedTermOperationId !== op.id || session.metadata?.organizationId !== orgId || session.client_reference_id !== orgId) throw new ConflictException('固定期限付款身份不匹配');
      if (session.status === 'expired') {
        await tx.billingOperation.update({ where: { id: op.id, organizationId: orgId }, data: { status: 'CANCELED', externalId: session.id, result: { state: 'EXPIRED_UNPAID' } } });
        continue;
      }
      if (session.payment_status !== 'paid') continue;
      const items = await stripe.checkout.sessions.listLineItems(session.id, { limit: 100 });
      if (items.has_more || items.data.length !== 1 || items.data[0].price?.id !== p.priceId || items.data[0].quantity !== p.quantity || session.currency !== p.currency || session.amount_total !== p.amount || session.amount_subtotal !== p.amount) throw new ConflictException('固定期限付款金额或席位不匹配');
      const invoiceId = idOf(session.invoice), intentId = idOf(session.payment_intent);
      if (!invoiceId || !intentId) throw new ConflictException('付款发票尚未就绪，请重试对账');
      const invoice = await stripe.invoices.retrieve(invoiceId);
      const intent = await stripe.paymentIntents.retrieve(intentId, { expand: ['latest_charge'] });
      if (invoice.status !== 'paid' || !invoice.status_transitions.paid_at || idOf(invoice.customer) !== customer || invoice.amount_paid !== p.amount || invoice.currency !== p.currency || intent.status !== 'succeeded' || intent.amount_received !== p.amount || intent.currency !== p.currency || idOf(intent.customer) !== customer) throw new ConflictException('固定期限付款凭证不一致');
      const charge = intent.latest_charge;
      if (!charge || typeof charge === 'string') throw new ConflictException('付款交易凭证尚未就绪');
      const start = new Date(invoice.status_transitions.paid_at * 1000), end = new Date(start.getTime() + p.termDays * 86400000);
      const refunded = charge.amount_refunded >= p.amount;
      const active = !refunded && end > new Date();
      const plan = await tx.plan.findUniqueOrThrow({ where: { id: p.planId } });
      const existing = await tx.subscription.findUnique({ where: { externalId: session.id, organizationId: orgId } });
      // Expiry is final for an old purchase; late events cannot extend or resurrect it.
      const status: 'ACTIVE' | 'CANCELED' = active && existing?.providerStatus !== 'expired' ? 'ACTIVE' : 'CANCELED';
      if (status === 'ACTIVE') {
        const other = await tx.subscription.findFirst({ where: { organizationId: orgId, externalId: { not: session.id }, provider: { in: ['stripe', 'paypal', 'stripe_fixed_term','wechat_fixed_term','alipay_fixed_term'] }, status: { in: ['ACTIVE', 'PAST_DUE'] } } });
        if (other) throw new ConflictException('已有其他有效付费权益，需人工核对');
      }
      const data = { organizationId: orgId, planId: plan.id, provider: 'stripe_fixed_term', status, seats: p.seats, providerStatus: refunded ? 'refunded' : status === 'ACTIVE' ? 'paid' : 'expired', cancelAtPeriodEnd: true, currentPeriodStart: start, currentPeriodEnd: end };
      await tx.subscription.upsert({ where: { externalId: session.id, organizationId: orgId }, create: { ...data, externalId: session.id }, update: data });
      await tx.billingOperation.update({ where: { id: op.id, organizationId: orgId }, data: { externalId: session.id, status: 'SUCCEEDED', error: null, result: { state: refunded ? 'REFUNDED' : status, invoiceId, paymentIntentId: intentId, start: start.toISOString(), end: end.toISOString() } } });
      if (status === 'ACTIVE') {
        await tx.subscription.updateMany({ where: { organizationId: orgId, provider: 'sandbox', status: { in: ['ACTIVE', 'PAST_DUE'] } }, data: { status: 'CANCELED' } });
        const entitlement = { planId: plan.id, seatsIncluded: p.seats, aiCreditsTotal: plan.aiCredits, maxProjects: plan.maxProjects, storageGb: plan.storageGb, features: plan.features as Prisma.InputJsonValue };
        await tx.entitlement.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, ...entitlement }, update: { ...entitlement, ...(!existing ? { aiCreditsUsed: 0 } : {}) } });
        await tx.organization.updateMany({ where: { id: orgId }, data: { planId: plan.id } });
        await tx.organization.updateMany({ where: { id: orgId, checkoutAttemptId: p.attemptId }, data: { checkoutAttemptId: null, checkoutProvider: null, checkoutUrl: null, checkoutExpiresAt: null } });
      }
    }
    return operations.length ? tx.subscription.findFirst({ where: { organizationId: orgId, provider: 'stripe_fixed_term', status: 'ACTIVE', currentPeriodEnd: { gt: new Date() } }, include: { plan: true } }) : null;
  }
}
