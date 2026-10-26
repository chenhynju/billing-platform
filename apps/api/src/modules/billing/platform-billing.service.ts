import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService, TxClient } from '../../prisma/prisma.service';
import { StripeBillingService } from './stripe.service';
import { PlanConfigDto, UsageDto, RefundDto, CouponDto } from './dto/platform-billing.dto';
import { validatePricing, metersOf } from './pricing';
import { normalizeBenefits } from './benefits';

export interface BillingActor { id: string; traceId: string; }
const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const fingerprint = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

@Injectable()
export class PlatformBillingService {
  constructor(private readonly prisma: PrismaService, private readonly stripe: StripeBillingService) {}

  catalog() { return this.prisma.plan.findMany({ orderBy: { code: 'asc' } }); }
  async snapshot(orgId: string) {
    const data = await this.prisma.withOrg(orgId, async tx => {
      const [subscriptions, invoices, operations, coupons, events] = await Promise.all([
        tx.subscription.findMany({ where: { organizationId: orgId }, include: { plan: true }, orderBy: { createdAt: 'desc' }, take: 100 }),
        tx.billingInvoice.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: 100 }),
        tx.billingOperation.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: 100 }),
        tx.billingCoupon.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: 100 }),
        tx.billingEvent.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' }, take: 50 }),
      ]);
      return { subscriptions, invoices, operations, coupons, events };
    });
    return { ...data, configuration: this.stripe.configuration() };
  }
  // Financial audit is mandatory: failed audit insertion rolls the business transaction back.
  private audit(tx: TxClient, orgId: string, actor: BillingActor, action: string, id: string, before: unknown, after: unknown) {
    return tx.operLog.create({ data: { organizationId: orgId, actorId: actor.id, title: '计费运营', action, resourceType: 'Billing', resourceId: id, traceId: actor.traceId, beforeValue: json(before), afterValue: json(after) } });
  }
  private async catalogWrite<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('套餐编码或 Stripe Price 已绑定其他版本，请使用新的唯一值');
      throw error;
    }
  }
  async editPlan(orgId: string, id: string, dto: PlanConfigDto, actor: BillingActor) {
    validatePricing(dto);
    const benefits = json(normalizeBenefits(dto.benefits ?? {}, (Object.keys(dto.benefits ?? {}).length ? await this.prisma.benefitDefinition.findMany() : [])));
    if (Object.values(dto.features).some(v => typeof v !== 'boolean')) throw new BadRequestException('权益开关必须为布尔值');
    if (!!dto.stripeMeteredPriceId !== !!dto.meterEventName || (!!dto.meterEventName !== (dto.usageUnitAmount > 0))) throw new BadRequestException('按量价格、计量事件名和正数单价必须同时配置');
    return this.catalogWrite(() => this.prisma.withOrg(orgId, async tx => {
      await tx.$executeRaw`SELECT id FROM bill_plan WHERE id = ${id} FOR UPDATE`;
      const before = await tx.plan.findUniqueOrThrow({ where: { id } });
      if (before.publication !== 'DRAFT') throw new ConflictException('只有未发布草稿可以编辑；调价请创建新版本');
      if (before.code !== dto.code) throw new ConflictException('版本编码创建后不能更改');
      const { monthlyMinor, yearlyMinor, benefits: _benefits, ...rest } = dto;
      const updated = await tx.plan.update({ where: { id }, data: { ...rest, meters: json(dto.meters ?? []), benefits, revision: { increment: 1 }, features: json(dto.features), priceMonthly: new Prisma.Decimal(monthlyMinor).div(100), priceYearly: new Prisma.Decimal(yearlyMinor).div(100), stripeTermPriceId: dto.stripeTermPriceId ?? null, stripeMonthlyPriceId: dto.stripeMonthlyPriceId ?? null, stripeYearlyPriceId: dto.stripeYearlyPriceId ?? null, stripeMeteredPriceId: dto.stripeMeteredPriceId ?? null, meterEventName: dto.meterEventName ?? null } });
      await this.audit(tx, orgId, actor, 'billing:plan_edit', id, before, updated);
      return updated;
    }));
  }
  async createPlan(orgId: string, dto: PlanConfigDto, actor: BillingActor) {
    validatePricing(dto);
    const benefits = json(normalizeBenefits(dto.benefits ?? {}, (Object.keys(dto.benefits ?? {}).length ? await this.prisma.benefitDefinition.findMany() : [])));
    if (Object.values(dto.features).some(v => typeof v !== 'boolean')) throw new BadRequestException('权益开关必须为布尔值');
    if (!!dto.stripeMeteredPriceId !== !!dto.meterEventName || (!!dto.meterEventName !== (dto.usageUnitAmount > 0))) throw new BadRequestException('按量价格、计量事件名和正数单价必须同时配置');
    return this.catalogWrite(() => this.prisma.withOrg(orgId, async tx => {
      const { monthlyMinor, yearlyMinor, benefits: _benefits, ...rest } = dto;
      const plan = await tx.plan.create({ data: { ...rest, meters: json(dto.meters ?? []), benefits, features: json(dto.features), priceMonthly: new Prisma.Decimal(monthlyMinor).div(100), priceYearly: new Prisma.Decimal(yearlyMinor).div(100), publication: 'DRAFT' } });
      await this.audit(tx, orgId, actor, 'billing:plan_create', plan.id, null, plan);
      return plan;
    }));
  }
  async publish(orgId: string, id: string, actor: BillingActor) {
    const plan = await this.prisma.plan.findUniqueOrThrow({ where: { id } });
    if (plan.publication !== 'DRAFT') throw new ConflictException('只有草稿可以发布；调价请创建新版本');
    const stripe = plan.purchaseMode==='FIXED_TERM'&&plan.currency==='cny'&&!plan.stripeTermPriceId ? null : this.stripe.client();
    if (plan.purchaseMode !== 'FIXED_TERM' && plan.pricingMode !== 'METERED' && !plan.stripeMonthlyPriceId && !plan.stripeYearlyPriceId) throw new BadRequestException('至少配置一个订阅价格');
    if(plan.purchaseMode==='FIXED_TERM'&&plan.stripeTermPriceId){
      validatePricing(plan,true);
      const price=await stripe!.prices.retrieve(plan.stripeTermPriceId!);
      if(!price.active||price.recurring||price.billing_scheme!=='per_unit'||price.currency!==plan.currency||price.unit_amount!==plan.termMinor||price.custom_unit_amount||price.transform_quantity)throw new BadRequestException('Stripe 一次性价格与套餐金额、币种不一致');
    }
    for (const [priceId, amount, interval] of [[plan.stripeMonthlyPriceId, plan.priceMonthly, 'month'], [plan.stripeYearlyPriceId, plan.priceYearly, 'year']] as const) {
      if (!priceId) continue;
      const price = await stripe!.prices.retrieve(priceId);
      if (!price.active || price.currency !== plan.currency || price.unit_amount !== Math.round(Number(amount) * 100) || price.recurring?.interval !== interval || price.recurring.interval_count !== 1 || price.recurring.usage_type !== 'licensed') throw new BadRequestException('Stripe 固定价格与套餐金额、币种、周期不一致');
    }
    if (plan.stripeMeteredPriceId) {
      const price = await stripe!.prices.retrieve(plan.stripeMeteredPriceId);
      if (!price.active || price.currency !== plan.currency || price.unit_amount !== plan.usageUnitAmount || price.billing_scheme !== 'per_unit' || price.recurring?.usage_type !== 'metered' || price.recurring.interval !== 'month' || price.recurring.interval_count !== 1 || !price.recurring.meter || !plan.stripeMonthlyPriceId || plan.stripeYearlyPriceId) throw new BadRequestException('按量首版仅支持月付、每单位整数分的 Meter 价格');
      const meter = await stripe!.billing.meters.retrieve(price.recurring.meter);
      if (meter.status !== 'active' || meter.event_name !== plan.meterEventName || meter.default_aggregation.formula !== 'sum' || meter.customer_mapping.event_payload_key !== 'stripe_customer_id' || meter.value_settings.event_payload_key !== 'value') throw new BadRequestException('Meter 事件名、sum 聚合或载荷映射不匹配');
    }
    validatePricing(plan, true);
    for (const meter of ((plan.meters ?? []) as unknown as import('./pricing').MeterConfig[])) {
      const price = await stripe!.prices.retrieve(meter.priceId);
      if (!price.active || price.currency !== plan.currency || price.unit_amount !== meter.unitAmount || price.billing_scheme !== 'per_unit' || price.recurring?.usage_type !== 'metered' || price.recurring.interval !== 'month' || price.recurring.interval_count !== 1 || !price.recurring.meter) throw new BadRequestException('多维价格与套餐不一致');
      const remote = await stripe!.billing.meters.retrieve(price.recurring.meter);
      if (remote.status !== 'active' || remote.event_name !== meter.eventName || remote.default_aggregation.formula !== 'sum' || remote.customer_mapping.event_payload_key !== 'stripe_customer_id' || remote.value_settings.event_payload_key !== 'value') throw new BadRequestException('多维Meter映射不一致');
    }
    return this.prisma.withOrg(orgId, async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('billing_catalog'))`;
      if(metersOf(plan).length){const others=await tx.plan.findMany({where:{id:{not:id},publication:{in:['PUBLISHED','ARCHIVED']}}});const ids=new Set(metersOf(plan).map(m=>m.priceId));if(others.some(other=>metersOf(other).some(m=>ids.has(m.priceId))))throw new ConflictException('按量Price已绑定其他已发布版本');}
      const updated = await tx.plan.updateMany({ where: { id, publication: 'DRAFT', revision: plan.revision }, data: { publication: 'PUBLISHED' } });
      if (!updated.count) throw new ConflictException('套餐状态已经变化');
      await this.audit(tx, orgId, actor, 'billing:plan_publish', id, { publication: 'DRAFT' }, { publication: 'PUBLISHED' });
      return { published: true };
    });
  }
  async archive(orgId: string, id: string, actor: BillingActor) {
    return this.prisma.withOrg(orgId, async tx => {
      const before = await tx.plan.findUniqueOrThrow({ where: { id } });
      if (before.code === 'FREE') throw new ConflictException('不能归档默认 FREE 套餐');
      await tx.plan.update({ where: { id }, data: { publication: 'ARCHIVED', status: 'DISABLED' } });
      await this.audit(tx, orgId, actor, 'billing:plan_archive', id, before, { publication: 'ARCHIVED' });
      return { archived: true };
    });
  }
  private async reserve(tx: TxClient, orgId: string, key: string, kind: string, payload: unknown, actor: BillingActor) {
    await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
    const old = await tx.billingOperation.findUnique({ where: { organizationId_key: { organizationId: orgId, key } } });
    const hash = fingerprint(payload);
    if (old) {
      if (old.kind !== kind || old.fingerprint !== hash) throw new ConflictException('幂等键已绑定其他参数');
      return old;
    }
    const op = await tx.billingOperation.create({ data: { organizationId: orgId, key, kind, fingerprint: hash, payload: json(payload) } });
    await this.audit(tx, orgId, actor, `billing:${kind.toLowerCase()}_reserve`, op.id, null, payload);
    return op;
  }
  async usage(orgId: string, dto: UsageDto, actor: BillingActor) {
    const timestamp = Math.floor(new Date(dto.occurredAt).getTime() / 1000);
    if (timestamp > Date.now() / 1000 || timestamp < Date.now() / 1000 - 30 * 86400) throw new BadRequestException('用量时间必须在过去 30 天内');
    const op = await this.prisma.withOrg(orgId, async tx => {
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const existing = await tx.billingOperation.findUnique({ where: { organizationId_key: { organizationId: orgId, key: dto.key } } });
      if (existing) {
        const p = existing.payload as any;
        if (existing.kind !== 'USAGE' || p.quantity !== dto.quantity || p.timestamp !== timestamp) throw new ConflictException('幂等键已绑定其他参数');
        return existing;
      }
      const org = await tx.organization.findUniqueOrThrow({ where: { id: orgId } });
      const sub = await tx.subscription.findFirst({ where: { organizationId: orgId, provider: 'stripe', status: 'ACTIVE', currentPeriodStart: { lte: new Date(dto.occurredAt) }, currentPeriodEnd: { gt: new Date(dto.occurredAt) } }, include: { plan: true } });
      if (!org.stripeCustomerId || !sub?.plan.meterEventName) throw new ConflictException('该账期没有有效的按量订阅');
      return this.reserve(tx, orgId, dto.key, 'USAGE', { quantity: dto.quantity, timestamp, eventName: sub.plan.meterEventName, customerId: org.stripeCustomerId }, actor);
    });
    return this.dispatch(orgId, op.id, actor);
  }
  async refund(orgId: string, dto: RefundDto, actor: BillingActor) {
    const op = await this.prisma.withOrg(orgId, async tx => {
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const old = await tx.billingOperation.findUnique({ where: { organizationId_key: { organizationId: orgId, key: dto.key } } });
      const payload = { invoiceId: dto.invoiceId, amount: dto.amount, reason: dto.reason };
      if (old) return this.reserve(tx, orgId, dto.key, 'REFUND', payload, actor);
      const invoice = await tx.billingInvoice.findFirst({ where: { id: dto.invoiceId, organizationId: orgId } });
      if (!invoice || invoice.status !== 'paid' || invoice.amountPaid < dto.amount) throw new BadRequestException('账单不存在、未支付或退款超过已付金额');
      if(invoice.externalId.startsWith('wechat:')||invoice.externalId.startsWith('alipay:'))throw new BadRequestException('直连订单需走对应渠道退款，不能使用 Stripe 退款');
      const reservations = await tx.billingOperation.findMany({ where: { organizationId: orgId, kind: 'REFUND', status: { notIn: ['FAILED', 'CANCELED'] } } });
      const matching = reservations.filter(r => (r.payload as any).invoiceId === dto.invoiceId);
      const confirmed = matching.filter(r => r.status === 'SUCCEEDED').reduce((n, r) => n + (r.payload as any).amount, 0);
      const unsettled = matching.filter(r => r.status !== 'SUCCEEDED').reduce((n, r) => n + (r.payload as any).amount, 0);
      const reserved = Math.max(invoice.amountRefunded, confirmed) + unsettled;
      if (reserved + dto.amount > invoice.amountPaid) throw new ConflictException('退款及待确认退款已占用可退余额');
      return this.reserve(tx, orgId, dto.key, 'REFUND', payload, actor);
    });
    return this.dispatch(orgId, op.id, actor);
  }
  async coupon(orgId: string, dto: CouponDto, actor: BillingActor) {
    if (new Date(dto.expiresAt).getTime() <= Date.now()) throw new BadRequestException('优惠券到期时间必须在未来');
    const { key, ...payload } = dto;
    const op = await this.prisma.withOrg(orgId, async tx => {
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const prior = await tx.billingOperation.findUnique({ where: { organizationId_key: { organizationId: orgId, key } } });
      if (!prior && await tx.billingCoupon.findUnique({ where: { code: dto.code } })) throw new ConflictException('优惠码已存在，请使用原操作重试');
      const operation = await this.reserve(tx, orgId, key, 'COUPON', payload, actor);
      if (!await tx.billingCoupon.findFirst({ where: { organizationId: orgId, code: dto.code } })) await tx.billingCoupon.create({ data: { organizationId: orgId, ...payload, expiresAt: new Date(payload.expiresAt) } });
      return operation;
    });
    return this.dispatch(orgId, op.id, actor);
  }
  async dispatch(orgId: string, id: string, actor: BillingActor) {
    const op = await this.prisma.withOrg(orgId, tx => tx.billingOperation.findFirst({ where: { id, organizationId: orgId } }));
    if (!op) throw new NotFoundException('操作不存在');
    if (!['USAGE','REFUND','COUPON'].includes(op.kind)) throw new BadRequestException('此任务须使用对应的恢复或计量入口');
    if (['SUCCEEDED', 'SUBMITTED', 'FAILED', 'CANCELED'].includes(op.status)) return op;
    // Stripe retains request keys for at least 24h. Beyond that, unknown creation must not be retried blindly.
    if (!op.externalId && Date.now() - op.createdAt.getTime() > 23 * 3600000) throw new ConflictException('结果未知且接近渠道幂等窗口，请人工核对外部记录');
    const p = op.payload as any;
    const stripe = this.stripe.client();
    try {
      let externalId = op.externalId;
      let status = 'SUBMITTED';
      let result: Record<string, unknown>;
      if (op.kind === 'USAGE') {
        const remote = await stripe.billing.meterEvents.create({ event_name: p.eventName, identifier: op.id, timestamp: p.timestamp, payload: { stripe_customer_id: p.customerId, value: String(p.quantity) } }, { idempotencyKey: `billing:${op.id}` });
        externalId = remote.identifier;
        result = { identifier: remote.identifier, note: '已提交计量；最终金额以 Stripe 出账为准' };
      } else if (op.kind === 'REFUND') {
        let remote;
        if (externalId) remote = await stripe.refunds.retrieve(externalId);
        else {
          const local = await this.prisma.withOrg(orgId, tx => tx.billingInvoice.findFirstOrThrow({ where: { id: p.invoiceId, organizationId: orgId } }));
          const org = await this.prisma.withOrg(orgId, tx => tx.organization.findUniqueOrThrow({ where: { id: orgId } }));
          const invoice = await stripe.invoices.retrieve(local.externalId);
          const customerId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id;
          if (customerId !== org.stripeCustomerId || invoice.status !== 'paid') throw new ConflictException('Stripe 账单归属或支付状态不一致');
          const payments = await stripe.invoicePayments.list({ invoice: invoice.id, limit: 100 });
          const payment = payments.data.filter(v => v.status === 'paid' && v.payment.type === 'payment_intent');
          if (payments.has_more || payment.length !== 1) throw new ConflictException('首版仅支持单笔 PaymentIntent 账单退款，请人工核对');
          const pi = payment[0].payment.payment_intent;
          const piId = typeof pi === 'string' ? pi : pi?.id;
          if (!piId) throw new ConflictException('账单没有可退款的付款记录');
          remote = await stripe.refunds.create({ payment_intent: piId, amount: p.amount, reason: p.reason, metadata: { billingOperationId: op.id, organizationId: orgId } }, { idempotencyKey: `billing:${op.id}` });
        }
        externalId = remote.id;
        status = remote.status === 'succeeded' ? 'SUCCEEDED' : remote.status === 'failed' ? 'FAILED' : remote.status === 'canceled' ? 'CANCELED' : 'PENDING';
        result = { refundId: remote.id, status: remote.status, amount: remote.amount, currency: remote.currency };
      } else if (op.kind === 'COUPON') {
        const coupon = await stripe.coupons.create({ id: `bp_${op.id}`, percent_off: p.percentOff, duration: 'once', name: p.code }, { idempotencyKey: `billing:coupon:${op.id}` });
        const promotion = await stripe.promotionCodes.create({ promotion: { type: 'coupon', coupon: coupon.id }, code: p.code, max_redemptions: p.maxRedemptions, expires_at: Math.floor(new Date(p.expiresAt).getTime() / 1000) }, { idempotencyKey: `billing:promotion:${op.id}` });
        externalId = promotion.id;
        status = 'SUCCEEDED';
        result = { promotionCodeId: promotion.id, code: promotion.code, active: promotion.active };
      } else throw new BadRequestException('操作类型不可重试');
      return await this.prisma.withOrg(orgId, async tx => {
        await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
        const latest = await tx.billingOperation.findFirstOrThrow({ where: { id, organizationId: orgId } });
        if (['SUCCEEDED', 'SUBMITTED', 'FAILED', 'CANCELED'].includes(latest.status)) return latest;
        const updated = await tx.billingOperation.update({ where: { id, organizationId: orgId }, data: { externalId, status, result: json(result), error: null } });
        if (op.kind === 'COUPON') await tx.billingCoupon.updateMany({ where: { organizationId: orgId, code: p.code }, data: { externalId, status: 'ACTIVE' } });
        await this.audit(tx, orgId, actor, 'billing:operation_sync', id, { status: op.status }, { status, externalId });
        return updated;
      });
    } catch (error) {
      await this.prisma.withOrg(orgId, tx => tx.billingOperation.updateMany({ where: { id, organizationId: orgId, status: { in: ['PENDING', 'UNKNOWN'] } }, data: { status: 'UNKNOWN', error: '渠道操作未能确认；使用同一操作重试或对账' } }));
      throw error;
    }
  }
}
