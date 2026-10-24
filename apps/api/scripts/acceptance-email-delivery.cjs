const assert=require('node:assert/strict');
module.exports=async({admin,db,check})=>{
 const {EmailDeliveryService}=require('../dist/modules/billing/email-delivery.service');
 const org=await admin.organization.findFirst({where:{slug:{startsWith:'email_'}}});
 if(!org)throw Error('notification fixture missing');
 const service=new EmailDeliveryService(db),suffix=Date.now();
 // Dedicated accepted receipt: the notifications suite intentionally cancels/exhausts its own jobs.
 const op=await admin.billingOperation.create({data:{organizationId:org.id,kind:'BILLING_EMAIL',key:'delivery_fixture_'+suffix,fingerprint:'delivery_fixture_'+suffix,payload:{purpose:'delivery-acceptance'},status:'SUCCEEDED',externalId:'email_delivery_'+suffix,result:{state:'PROVIDER_ACCEPTED'}}});
 const event=type=>({type,created_at:new Date().toISOString(),data:{email_id:op.externalId,organization_id:'org2',to:['private@example.test']}});
 const delivered=event('email.delivered');delivered.data.tags={app:'collabspace'};
 await service.receive('delivery_'+suffix,delivered);
 let saved=await admin.billingOperation.findUniqueOrThrow({where:{id:op.id}});
 check('email delivery maps provider receipt instead of forged organization',saved.result.deliveryState==='DELIVERED');
 check('email duplicate provider event is idempotent',(await service.receive('delivery_'+suffix,delivered)).duplicate===true);
 await assert.rejects(service.receive('delivery_'+suffix,event('email.bounced')),e=>e.getStatus()===409);
 check('email conflicting event identifier is rejected',true);
 await service.receive('sent_'+suffix,event('email.sent'));
 saved=await admin.billingOperation.findUniqueOrThrow({where:{id:op.id}});
 check('late sent event cannot downgrade confirmed delivery',saved.result.deliveryState==='DELIVERED');
 await service.receive('bounce_'+suffix,event('email.bounced'));
 saved=await admin.billingOperation.findUniqueOrThrow({where:{id:op.id}});
 check('email bounce is retained separately from successful send and raises alert',saved.status==='SUCCEEDED'&&saved.result.deliveryState==='BOUNCED'&&await admin.billingOperation.count({where:{organizationId:org.id,kind:'ALERT',key:'alert:'+op.id,status:'PENDING'}})===1);
 check('email callback stores no recipient or body',!JSON.stringify(await admin.billingEvent.findMany({where:{provider:'resend'}})).includes('private@example.test'));
 check('foreign tenant cannot read email event',await db.withOrg('org2',tx=>tx.billingEvent.count({where:{provider:'resend',eventId:'delivery_'+suffix}}))===0);
 await assert.rejects(service.receive('unknown_'+suffix,{...event('email.delivered'),data:{email_id:'unknown'}}),e=>e.getStatus()===503);
 check('unmapped early callback asks provider to retry rather than losing event',true);
 for(const app of ['collabspace','portfolio'])check('unmapped signed '+app+' receipt is ignored', (await service.receive('foreign_'+app+'_'+suffix,{...event('email.delivered'),data:{email_id:'foreign_'+app,tags:{app}}})).ignored===true);
};
