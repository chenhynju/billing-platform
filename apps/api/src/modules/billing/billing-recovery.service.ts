import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { BillingNotificationsService } from './billing-notifications.service';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { StripeBillingService } from './stripe.service';
import { PayPalBillingService } from './paypal.service';
import { raiseBillingAlert } from './billing-alert';

type Provider='stripe'|'paypal';
const json=(v:unknown)=>JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const ref=(v:any)=>typeof v==='string'?v:v?.id;
/** Only signed, mapped events reach receive(). Acknowledgement requires durable storage. */
@Injectable()
export class BillingRecoveryService {
  private running=false;
  private readonly logger=new Logger(BillingRecoveryService.name);
  constructor(private readonly prisma:PrismaService,private readonly stripe:StripeBillingService,private readonly paypal:PayPalBillingService,private readonly config:ConfigService,@Optional() private readonly notifications?:BillingNotificationsService){}

  private provider(value:string):Provider{if(value!=='stripe'&&value!=='paypal')throw new BadRequestException('无效支付渠道');return value;}
  private snapshot(provider:Provider,event:any){
    if(provider==='paypal')return {id:event.id,event_type:event.event_type,resource:{id:event.resource?.id,billing_agreement_id:event.resource?.billing_agreement_id}};
    const o=event.data.object;
    return {id:event.id,type:event.type,livemode:event.livemode,data:{object:{id:o.id,object:o.object,customer:ref(o.customer),charge:ref(o.charge),metadata:{organizationId:o.metadata?.organizationId,fixedTermOperationId:o.metadata?.fixedTermOperationId}}}};
  }
  async receive(provider:Provider,event:any){
    const org=await (provider==='stripe'?this.stripe.resolveOrganization(event):this.paypal.resolveOrganization(event));
    if(!org)return {received:true,ignored:true};
    const payload=json({provider,event:this.snapshot(provider,event)}),fingerprint=hash(payload),key=`webhook:${provider}:${event.id}`;
    const op=await this.prisma.withOrg(org.id,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${org.id} FOR UPDATE`;
      const old=await tx.billingOperation.findUnique({where:{organizationId_key:{organizationId:org.id,key}}});
      if(old){if(old.fingerprint!==fingerprint)throw new ConflictException('事件ID已绑定其他内容');return old;}
      const created=await tx.billingOperation.create({data:{organizationId:org.id,key,kind:'WEBHOOK',fingerprint,payload,nextAttemptAt:new Date()}});
      await tx.operLog.create({data:{organizationId:org.id,actorId:null,title:'已验签支付事件入队',action:'billing:webhook_received',resourceType:'BillingOperation',resourceId:created.id,traceId:event.id,afterValue:{provider,eventId:event.id}}});
      return created;
    });
    if(op.status==='SUCCEEDED')return {received:true,duplicate:true};
    const result=await this.dispatch(org.id,op.id);
    return result.processed?{received:true,...(result.result as object)}:{received:true,queued:true};
  }
  async dispatch(orgId:string,id:string){
    const token=randomUUID();
    const op=await this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const row=await tx.billingOperation.findFirst({where:{id,organizationId:orgId,kind:{in:['WEBHOOK','RECONCILE']}}});
      if(!row||!['PENDING','UNKNOWN'].includes(row.status)||row.leaseUntil&&row.leaseUntil>new Date()||row.nextAttemptAt&&row.nextAttemptAt>new Date())return null;
      if(row.attempts>=8){await tx.billingOperation.update({where:{id,organizationId:orgId},data:{status:'FAILED',leaseToken:null,leaseUntil:null,error:'REVIEW_REQUIRED：自动恢复次数已用尽'}});await raiseBillingAlert(tx,orgId,id,'RETRIES_EXHAUSTED');return null;}
      return tx.billingOperation.update({where:{id,organizationId:orgId},data:{leaseToken:token,leaseUntil:new Date(Date.now()+120000),attempts:{increment:1}}});
    });
    if(!op)return {processed:false};
    const p=op.payload as any,provider=this.provider(p.provider);
    try{
      const result=op.kind==='WEBHOOK'?await (provider==='stripe'?this.stripe.handle(p.event):this.paypal.handle(p.event)):await (provider==='stripe'?this.stripe.reconcile(orgId):this.paypal.reconcile(orgId));
      await this.prisma.withOrg(orgId,async tx=>{
        const updated=await tx.billingOperation.updateMany({where:{id,organizationId:orgId,leaseToken:token},data:{status:'SUCCEEDED',leaseToken:null,leaseUntil:null,nextAttemptAt:null,error:null,result:json(result)}});
        if(updated.count){
          const closed=await tx.billingOperation.updateMany({where:{organizationId:orgId,key:`alert:${id}`,kind:'ALERT',status:'PENDING'},data:{status:'SUCCEEDED',result:{state:'RESOLVED'}}});
          if(closed.count)await tx.operLog.create({data:{organizationId:orgId,actorId:null,title:'计费告警恢复',action:'billing:alert_resolved',resourceType:'BillingOperation',resourceId:id,traceId:`recovery:${id}`,beforeValue:{state:'OPEN'},afterValue:{state:'RESOLVED'}}});
        }
      });
      return {processed:true,result};
    }catch{
      await this.prisma.withOrg(orgId,async tx=>{
        const updated=await tx.billingOperation.updateMany({where:{id,organizationId:orgId,leaseToken:token},data:{status:op.attempts>=8?'FAILED':'UNKNOWN',leaseToken:null,leaseUntil:null,nextAttemptAt:new Date(Date.now()+Math.min(1800000,30000*2**(op.attempts-1))),error:'渠道状态同步失败；保留原事件与组织，等待恢复'}});
        if(updated.count)await raiseBillingAlert(tx,orgId,id,op.kind==='WEBHOOK'?'WEBHOOK_SYNC_FAILED':'RECONCILIATION_FAILED');
      });
      this.logger.error(`Billing recovery pending org=${orgId} operation=${id}`);
      return {processed:false,queued:true};
    }
  }
  async retry(orgId:string,id:string,actor:{id:string;traceId:string}){
    const email=await this.prisma.withOrg(orgId,tx=>tx.billingOperation.findFirst({where:{id,organizationId:orgId,kind:'BILLING_EMAIL'}}));
    if(email&&this.notifications)return this.notifications.retry(orgId,id,actor);
    await this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const op=await tx.billingOperation.findFirst({where:{id,organizationId:orgId,kind:{in:['WEBHOOK','RECONCILE']}}});
      if(!op)throw new NotFoundException('恢复任务不存在');
      if(op.status==='SUCCEEDED')return;
      if(op.leaseUntil&&op.leaseUntil>new Date())throw new ConflictException('已有工作进程处理此任务');
      await tx.billingOperation.update({where:{id,organizationId:orgId},data:{status:'PENDING',attempts:0,nextAttemptAt:new Date(),leaseToken:null,leaseUntil:null}});
      await tx.operLog.create({data:{organizationId:orgId,actorId:actor.id,title:'计费恢复重试',action:'billing:recovery_retry',resourceType:'BillingOperation',resourceId:id,traceId:actor.traceId,beforeValue:{status:op.status},afterValue:{status:'PENDING'}}});
    });
    return this.dispatch(orgId,id);
  }
  async enqueueReconcile(orgId:string,value:string,slot=Math.floor(Date.now()/900000)){
    const provider=this.provider(value),key=`reconcile:${provider}:${slot}`;
    return this.prisma.withOrg(orgId,tx=>tx.billingOperation.upsert({where:{organizationId_key:{organizationId:orgId,key}},create:{organizationId:orgId,key,kind:'RECONCILE',fingerprint:key,payload:{provider},nextAttemptAt:new Date()},update:{}}));
  }
  async flush(orgId:string,actor?:{id:string;traceId:string}){
    if(this.notifications)await this.notifications.flush(orgId);
    if(actor)await this.prisma.withOrg(orgId,tx=>tx.operLog.create({data:{organizationId:orgId,actorId:actor.id,title:'人工触发计费恢复',action:'billing:recovery_flush',resourceType:'Organization',resourceId:orgId,traceId:actor.traceId,afterValue:{action:'PROCESS_DUE_TASKS'}}}));
    const rows=await this.prisma.withOrg(orgId,tx=>tx.billingOperation.findMany({where:{organizationId:orgId,kind:{in:['WEBHOOK','RECONCILE']},status:{in:['PENDING','UNKNOWN']},OR:[{nextAttemptAt:null},{nextAttemptAt:{lte:new Date()}}]},orderBy:{createdAt:'asc'},take:10}));
    for(const row of rows)await this.dispatch(orgId,row.id);
    return {scanned:rows.length};
  }
  async status(orgId:string){
    return this.prisma.withOrg(orgId,async tx=>({
      operations:await tx.billingOperation.findMany({where:{organizationId:orgId,kind:{in:['WEBHOOK','RECONCILE','ALERT','BILLING_EMAIL']}},orderBy:{createdAt:'desc'},take:100}),
      openAlerts:await tx.billingOperation.count({where:{organizationId:orgId,kind:'ALERT',status:'PENDING'}}),
      workerEnabled:this.config.get('BILLING_RECOVERY_WORKER_ENABLED')==='true',
    }));
  }
  @Cron(CronExpression.EVERY_MINUTE)
  async tick(){
    if(this.config.get('BILLING_RECOVERY_WORKER_ENABLED')!=='true'||this.running)return;
    this.running=true;
    const allowed=String(this.config.get('BILLING_RECOVERY_ORGANIZATION_IDS','')).split(',').map(s=>s.trim()).filter(Boolean);
    try{
      let cursor:string|undefined;
      for(;;){
        const orgs=await this.prisma.withBillingMaintenance(tx=>tx.organization.findMany({where:{...(allowed.length?{id:{in:allowed}}:{}),OR:[{stripeCustomerId:{not:null}},{paypalSubscriptionId:{not:null}}]},select:{id:true,stripeCustomerId:true,paypalSubscriptionId:true},orderBy:{id:'asc'},take:100,...(cursor?{cursor:{id:cursor},skip:1}:{})}));
        for(const org of orgs){try{if(org.stripeCustomerId)await this.enqueueReconcile(org.id,'stripe');if(org.paypalSubscriptionId)await this.enqueueReconcile(org.id,'paypal');await this.flush(org.id);}catch{this.logger.error(`Billing recovery scan failed org=${org.id}`);}}
        if(orgs.length<100)break;cursor=orgs[orgs.length-1].id;
      }
    }finally{this.running=false;}
  }
}
