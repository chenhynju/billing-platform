import { Prisma } from '@prisma/client';
import { TxClient } from '../../prisma/prisma.service';

/** Caller owns a tenant transaction. Never remove members or resources on expiry. */
export async function expireFixedTerms(tx: TxClient, orgId: string, traceId: string, now = new Date()) {
  await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
  const due = await tx.subscription.findMany({ where: { organizationId: orgId, provider: { in: ['stripe_fixed_term','wechat_fixed_term','alipay_fixed_term'] }, status: 'ACTIVE', currentPeriodEnd: { lte: now } } });
  if (!due.length) return 0;
  await tx.subscription.updateMany({ where: { organizationId: orgId, id: { in: due.map(s => s.id) }, status: 'ACTIVE' }, data: { status: 'CANCELED', providerStatus: 'expired' } });
  const other = await tx.subscription.findFirst({ where: { organizationId: orgId, status: { in: ['ACTIVE', 'PAST_DUE'] } } });
  if (!other) {
    const free = await tx.plan.findUniqueOrThrow({ where: { code: 'FREE' } });
    const data = { planId: free.id, seatsIncluded: free.seatsIncluded, aiCreditsTotal: free.aiCredits, maxProjects: free.maxProjects, storageGb: free.storageGb, features: free.features as Prisma.InputJsonValue };
    await tx.entitlement.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, ...data }, update: data });
    await tx.organization.update({ where: { id: orgId }, data: { planId: free.id } });
  }
  await tx.operLog.create({ data: { organizationId: orgId, actorId: null, title: '固定期限席位到期', action: 'billing:fixed_term_expired', resourceType: 'Subscription', traceId, beforeValue: { subscriptionIds: due.map(s => s.id), status: 'ACTIVE' }, afterValue: { status: 'CANCELED', retainedResources: true } } });
  return due.length;
}
