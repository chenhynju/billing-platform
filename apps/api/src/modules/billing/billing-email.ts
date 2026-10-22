import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

/** Transactional outbox: BillingOperation already has organization RLS and durable leases. */
export async function queueBillingEmail(tx:Prisma.TransactionClient,orgId:string,invoiceId:string,event:'PAYMENT_FAILED'|'PAYMENT_RECOVERED'){
  const members=await tx.membership.findMany({where:{organizationId:orgId,status:'ACTIVE',user:{emailVerifiedAt:{not:null},status:'NORMAL'},roles:{some:{role:{key:{in:['OWNER','FINANCE']},status:'NORMAL'}}}},select:{userId:true}});
  for(const member of members){
    const key=`billing-email:${invoiceId}:${event}:${member.userId}`;
    await tx.billingOperation.upsert({where:{organizationId_key:{organizationId:orgId,key}},create:{organizationId:orgId,key,kind:'BILLING_EMAIL',fingerprint:createHash('sha256').update(key).digest('hex'),payload:{invoiceId,event,userId:member.userId},nextAttemptAt:new Date()},update:{}});
  }
}
