import { TxClient } from '../../prisma/prisma.service';

/** Durable operator alert, deduplicated by its source intent; never includes provider error bodies. */
export async function raiseBillingAlert(tx:TxClient,organizationId:string,sourceId:string,category:string){
  const key=`alert:${sourceId}`;
  const prior=await tx.billingOperation.findUnique({where:{organizationId_key:{organizationId,key}}});
  if(prior&&prior.status==='PENDING')return;
  await tx.billingOperation.upsert({where:{organizationId_key:{organizationId,key}},create:{organizationId,key,kind:'ALERT',fingerprint:key,payload:{sourceId,category},status:'PENDING',result:{state:'OPEN'}},update:{status:'PENDING',result:{state:'OPEN'}}});
  await tx.operLog.create({data:{organizationId,actorId:null,title:'计费异常告警',action:'billing:alert_opened',resourceType:'BillingOperation',resourceId:sourceId,traceId:key,afterValue:{category,state:'OPEN'}}});
}
