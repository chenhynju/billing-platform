import { expireFixedTerms } from './fixed-term-expiry';
import { ConflictException } from '@nestjs/common';
import { TxClient } from '../../prisma/prisma.service';
/** Lock before reading counts. Pending purchased seats and scheduled downgrades also reserve a ceiling. */
export async function billingCapacity(tx:TxClient,orgId:string){
  await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
  await expireFixedTerms(tx,orgId,'billing:capacity');
  const entitlement=await tx.entitlement.findUnique({where:{organizationId:orgId}});
  let seats=entitlement?.seatsIncluded??Number.MAX_SAFE_INTEGER,projects=entitlement?.maxProjects??Number.MAX_SAFE_INTEGER;
  const org=await tx.organization.findUniqueOrThrow({where:{id:orgId}});
  if(org.checkoutProvider==='stripe'&&org.checkoutPlanKey&&(!org.checkoutExpiresAt||org.checkoutExpiresAt>new Date())){
    const [code,,quantity]=org.checkoutPlanKey.split(':');const plan=await tx.plan.findUnique({where:{code}});
    if(plan){seats=Math.min(seats,plan.seatBased?Number(quantity??1):plan.seatsIncluded);projects=Math.min(projects,plan.maxProjects);}
  }
  const changes=await tx.billingOperation.findMany({where:{organizationId:orgId,kind:'CHANGE',status:'SUBMITTED'}});
  for(const change of changes){if((change.result as any)?.state!=='SCHEDULED')continue;const p=change.payload as any;const plan=await tx.plan.findUnique({where:{id:p.targetPlanId}});if(plan){seats=Math.min(seats,plan.seatBased?p.quantity:plan.seatsIncluded);projects=Math.min(projects,plan.maxProjects);}}
  return {seats,projects};
}
export async function assertSeatAddition(tx:TxClient,orgId:string,additional=1){
  if(additional<=0)return;
  const caps=await billingCapacity(tx,orgId);
  const active=await tx.membership.count({where:{organizationId:orgId,status:'ACTIVE'}});
  if(active+additional>caps.seats)throw new ConflictException({code:'SEAT_LIMIT',message:`超过已购或已计划套餐的席位上限（${caps.seats}），请先调整订阅`});
}
