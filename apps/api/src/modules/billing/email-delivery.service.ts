import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { raiseBillingAlert } from './billing-alert';

const states:Record<string,string>={'email.sent':'SENT','email.delivered':'DELIVERED','email.delivery_delayed':'DELAYED','email.bounced':'BOUNCED','email.complained':'COMPLAINED','email.failed':'FAILED'};
const rank:Record<string,number>={SENT:1,DELAYED:2,DELIVERED:3,FAILED:4,BOUNCED:5,COMPLAINED:6};
@Injectable()
export class EmailDeliveryService {
  constructor(private readonly prisma:PrismaService){}
  async receive(eventId:string,event:any){
    if(!Object.prototype.hasOwnProperty.call(states,event?.type))return {received:true,ignored:true};
    const state=states[event.type];
    const emailId=event?.data?.email_id;
    const time=new Date(event?.created_at);
    if(typeof emailId!=='string'||!emailId||!Number.isFinite(time.getTime()))throw new BadRequestException('邮件事件缺少有效标识或时间');
    // Resolve only a known provider receipt; never use organization IDs from callback data.
    const matches=await this.prisma.withEmailReceiptLookup(emailId,tx=>tx.billingOperation.findMany({where:{kind:'BILLING_EMAIL',externalId:emailId},select:{id:true,organizationId:true},take:2}));
    const tags=event?.data?.tags;
    const app=Array.isArray(tags)?tags.find((t:any)=>t?.name==='app')?.value:tags?.app;
    // Existing billing receipts always win. Unknown untagged events retain retry semantics.
    if(matches.length===0&&['collabspace','portfolio'].includes(app))return {received:true,ignored:true};
    if(matches.length!==1)throw new ServiceUnavailableException('邮件任务尚未关联或需人工复核');
    const mapped=matches[0];
    return this.prisma.withOrg(mapped.organizationId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${mapped.organizationId} FOR UPDATE`;
      const payload={emailId,state,occurredAt:time.toISOString()};
      const old=await tx.billingEvent.findUnique({where:{provider_eventId:{provider:'resend',eventId}}});
      if(old){if(Object.entries(payload).some(([k,v])=>(old.payload as any)?.[k]!==v))throw new ConflictException('邮件事件标识冲突');return {received:true,duplicate:true};}
      const op=await tx.billingOperation.findFirstOrThrow({where:{id:mapped.id,organizationId:mapped.organizationId,kind:'BILLING_EMAIL',externalId:emailId}});
      const result=(op.result??{}) as Record<string,any>;
      await tx.billingEvent.create({data:{organizationId:mapped.organizationId,provider:'resend',eventId,type:event.type,payload,processed:true}});
      const previous=String(result.deliveryState??'');
      if((rank[state]??0)>=(rank[previous]??0)){
        await tx.billingOperation.update({where:{id:op.id},data:{result:{...result,deliveryState:state,deliveryOccurredAt:time.toISOString(),deliveryEventId:eventId}}});
        if(['FAILED','BOUNCED','COMPLAINED'].includes(state))await raiseBillingAlert(tx,mapped.organizationId,op.id,'EMAIL_'+state);
      }
      await tx.operLog.create({data:{organizationId:mapped.organizationId,actorId:null,title:'邮件渠道投递事件',action:'billing:email_delivery',resourceType:'BillingOperation',resourceId:op.id,traceId:eventId,beforeValue:{deliveryState:previous||'UNKNOWN'},afterValue:payload}});
      return {received:true};
    });
  }
}
