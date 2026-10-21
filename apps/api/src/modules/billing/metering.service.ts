import { raiseBillingAlert } from './billing-alert';
import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService, TxClient } from '../../prisma/prisma.service';
import { StripeBillingService } from './stripe.service';
import { metersOf } from './pricing';

@Injectable()
export class MeteringService {
  private running=false;
  private readonly logger=new Logger(MeteringService.name);
  constructor(private readonly prisma: PrismaService, private readonly stripe: StripeBillingService, private readonly config: ConfigService) {}
  /** Call inside the authorized business transaction; businessId must be a server-owned event ID. */
  async recordInTransaction(tx: TxClient, orgId: string, event: {businessId:string;source:'message'|'server';quantity:number;occurredAt:Date;dimension?:string}) {
    if(!Number.isSafeInteger(event.quantity)||event.quantity<1||event.quantity>100000000||!event.businessId||event.businessId.length>120||!Number.isFinite(event.occurredAt.getTime())) throw new BadRequestException('无效业务计量事件');
    await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
    const key=`meter:${event.source}:${event.dimension??event.source}:${event.businessId}`;
    const identity={source:event.source,dimension:event.dimension??null,businessId:event.businessId,quantity:event.quantity,timestamp:Math.floor(event.occurredAt.getTime()/1000)};
    const fingerprint=createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    const previous=await tx.billingOperation.findUnique({where:{organizationId_key:{organizationId:orgId,key}}});
    if(previous){if(previous.fingerprint!==fingerprint)throw new ConflictException('业务事件已绑定不同计量参数');return previous;}
    const sub=await tx.subscription.findFirst({where:{organizationId:orgId,provider:'stripe',status:'ACTIVE',currentPeriodStart:{lte:event.occurredAt},currentPeriodEnd:{gt:event.occurredAt}},include:{plan:true}});
    if(!sub)return {skipped:true,reason:'NO_ACTIVE_STRIPE_SUBSCRIPTION'};
    const dimensions=metersOf(sub.plan).filter(m=>m.source===event.source&&(!event.dimension||m.key===event.dimension));
    if(!dimensions.length)return {skipped:true,reason:'SOURCE_NOT_METERED'};
    if(dimensions.length!==1)throw new ConflictException('服务端计量必须明确唯一维度');
    const org=await tx.organization.findUniqueOrThrow({where:{id:orgId}});
    if(!org.stripeCustomerId)throw new ConflictException('已计费组织缺少渠道客户映射');
    const meter=dimensions[0];const trialFree=sub.providerStatus==='trialing';
    return tx.billingOperation.create({data:{organizationId:orgId,key,kind:'METER',fingerprint,payload:{...identity,eventName:meter.eventName,priceId:meter.priceId,planId:sub.planId,customerId:org.stripeCustomerId},status:trialFree?'SUCCEEDED':'PENDING',result:trialFree?{state:'TRIAL_FREE'}:undefined,nextAttemptAt:new Date()}});
  }
  async dispatch(orgId:string,id:string) {
    const token=randomUUID();
    const op=await this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const row=await tx.billingOperation.findFirstOrThrow({where:{id,organizationId:orgId,kind:'METER'}});
      if(!['PENDING','UNKNOWN'].includes(row.status))return null;
      if(row.leaseUntil&&row.leaseUntil>new Date()||row.nextAttemptAt&&row.nextAttemptAt>new Date())return null;
      if(row.attempts>=6||Date.now()-row.createdAt.getTime()>23*3600000){await tx.billingOperation.update({where:{id},data:{status:'FAILED',error:'REVIEW_REQUIRED：超出自动重试次数或渠道幂等窗口'}});await raiseBillingAlert(tx,orgId,id,'METER_REVIEW_REQUIRED');return null;}
      return tx.billingOperation.update({where:{id},data:{leaseToken:token,leaseUntil:new Date(Date.now()+60000),attempts:{increment:1}}});
    });
    if(!op)return {dispatched:false};
    const p=op.payload as any;
    try {
      const remote=await this.stripe.client().billing.meterEvents.create({event_name:p.eventName,identifier:op.id,timestamp:p.timestamp,payload:{stripe_customer_id:p.customerId,value:String(p.quantity)}},{idempotencyKey:`meter:${op.id}`});
      await this.prisma.withOrg(orgId,tx=>tx.billingOperation.updateMany({where:{id,organizationId:orgId,leaseToken:token},data:{status:'SUBMITTED',externalId:remote.identifier,leaseUntil:null,leaseToken:null,error:null,result:{state:'PROVIDER_ACCEPTED',note:'不是出账或收款确认'}}}));
      return {dispatched:true};
    }catch{
      await this.prisma.withOrg(orgId,tx=>tx.billingOperation.updateMany({where:{id,organizationId:orgId,leaseToken:token},data:{status:'UNKNOWN',leaseUntil:null,leaseToken:null,nextAttemptAt:new Date(Date.now()+Math.min(3600000,30000*2**(op.attempts-1))),error:'渠道结果未知；保留同一事件标识重试'}}));
      return {dispatched:false,retry:true};
    }
  }
  async flush(orgId:string){
    const rows=await this.prisma.withOrg(orgId,tx=>tx.billingOperation.findMany({where:{organizationId:orgId,kind:'METER',status:{in:['PENDING','UNKNOWN']},OR:[{nextAttemptAt:null},{nextAttemptAt:{lte:new Date()}}]},orderBy:{createdAt:'asc'},take:10}));
    const results: {dispatched:boolean;retry?:boolean}[]=[];for(const row of rows)results.push(await this.dispatch(orgId,row.id));return {processed:results.length,results};
  }
  @Cron(CronExpression.EVERY_MINUTE)
  async tick(){
    if(this.config.get('BILLING_WORKER_ENABLED')!=='true'||this.running)return;
    this.running=true;
    const allowed=String(this.config.get('BILLING_METERING_ORGANIZATION_IDS','')).split(',').map(s=>s.trim()).filter(Boolean);
    try{let cursor:string|undefined;for(;;){const orgs=await this.prisma.withBillingMaintenance(tx=>tx.organization.findMany({where:{stripeCustomerId:{not:null},...(allowed.length?{id:{in:allowed}}:{})},select:{id:true},orderBy:{id:'asc'},take:100,...(cursor?{cursor:{id:cursor},skip:1}:{})}));for(const org of orgs)await this.flush(org.id);if(orgs.length<100)break;cursor=orgs[orgs.length-1].id;}}
    catch{this.logger.error('Metering worker failed; pending intents are retained');}finally{this.running=false;}
  }
}
