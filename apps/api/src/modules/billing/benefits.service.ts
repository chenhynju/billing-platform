import { ConflictException, ForbiddenException, Injectable, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, TxClient } from '../../prisma/prisma.service';
import { Benefits, monthStart, reservedBenefits } from './benefits';
import { BenefitDefinitionDto } from './dto/platform-billing.dto';
import { BillingActor } from './platform-billing.service';

@Injectable()
export class BenefitsService {
  constructor(private readonly prisma: PrismaService) {}
  definitions() { return this.prisma.benefitDefinition.findMany({ orderBy: { createdAt: 'asc' } }); }
  async create(orgId: string, dto: BenefitDefinitionDto, actor: BillingActor) {
    const options = dto.options ?? [];
    if (reservedBenefits.has(dto.key) || !dto.name.trim() || (dto.kind === 'LEVEL' ? !options.length || new Set(options).size !== options.length || options.some(x => !x.trim()) : options.length > 0)) throw new BadRequestException('内置权益名称保留，服务等级必须提供不重复的选项，其他类型不接受选项');
    try {
      return await this.prisma.withOrg(orgId, async tx => {
        const row = await tx.benefitDefinition.create({ data: { ...dto, options } });
        await tx.operLog.create({ data: { organizationId: orgId, actorId: actor.id, traceId: actor.traceId, title: '权益目录', action: 'billing:benefit_create', resourceType: 'BenefitDefinition', resourceId: row.key, afterValue: JSON.parse(JSON.stringify(row)) as Prisma.InputJsonValue } });
        return row;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('权益标识已存在');
      throw error;
    }
  }
  private async effective(tx: TxClient, orgId: string, now: Date): Promise<Benefits> {
    const entitlement = await tx.entitlement.findUnique({ where: { organizationId: orgId }, include: { plan: true } });
    if (!entitlement) return {};
    if (entitlement.plan.code !== 'FREE') {
      const sub = await tx.subscription.findFirst({ where: { organizationId: orgId, planId: entitlement.planId, status: 'ACTIVE', currentPeriodStart: { lte: now }, currentPeriodEnd: { gt: now } } });
      if (!sub || !['PUBLISHED', 'ARCHIVED'].includes(entitlement.plan.publication)) return {};
    }
    return entitlement.plan.benefits as unknown as Benefits;
  }
  async overview(orgId: string) {
    return this.prisma.withOrg(orgId, async tx => {
      const now = new Date();
      const benefits = await this.effective(tx, orgId, now);
      const usage = await tx.benefitUsage.groupBy({ by: ['key'], where: { organizationId: orgId, periodStart: monthStart(now) }, _sum: { quantity: true } });
      return { benefits, usage: Object.fromEntries(usage.map(u => [u.key, u._sum.quantity ?? 0])), periodStart: monthStart(now).toISOString(), period: 'UTC_MONTH' };
    });
  }
  /** Trusted business code only: call AFTER RBAC/resource checks, in the same transaction as the business action. */
  async assertInTransaction(tx: TxClient, orgId: string, key: string, required: number | string = 1) {
    const benefits = await this.effective(tx, orgId, new Date());
    const benefit = Object.prototype.hasOwnProperty.call(benefits, key) ? benefits[key] : undefined;
    if (!benefit || benefit.definition.kind === 'QUOTA' || (benefit.definition.kind === 'BOOLEAN' && benefit.value !== true) || (benefit.definition.kind === 'LEVEL' && benefit.value !== required) || (benefit.definition.kind === 'LIMIT' && (typeof required !== 'number' || !Number.isSafeInteger(required) || required < 0 || (benefit.value !== null && required > Number(benefit.value))))) throw new ForbiddenException('套餐未包含所需权益或已达上限');
    return benefit;
  }
  async consumeInTransaction(tx: TxClient, orgId: string, key: string, quantity: number, requestKey: string, now = new Date()) {
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2000000000 || !/^[a-zA-Z0-9_:.-]{8,100}$/.test(requestKey)) throw new BadRequestException('无效的消费数量或业务请求键');
    await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
    const before = await tx.benefitUsage.findUnique({ where: { organizationId_requestKey: { organizationId: orgId, requestKey } } });
    if (before) {
      if (before.key !== key || before.quantity !== quantity) throw new ConflictException('业务请求键绑定了其他消费');
      return before;
    }
    const benefits = await this.effective(tx, orgId, now);
    const benefit = Object.prototype.hasOwnProperty.call(benefits, key) ? benefits[key] : undefined;
    if (!benefit || benefit.definition.kind !== 'QUOTA') throw new ForbiddenException('当前订阅未授权此周期配额');
    const periodStart = monthStart(now);
    const aggregate = await tx.benefitUsage.aggregate({ where: { organizationId: orgId, key, periodStart }, _sum: { quantity: true } });
    if (benefit.value !== null && (aggregate._sum.quantity ?? 0) + quantity > Number(benefit.value)) throw new ConflictException('当月权益额度不足');
    return tx.benefitUsage.create({ data: { organizationId: orgId, key, periodStart, requestKey, quantity } });
  }
}
