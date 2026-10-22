import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { raiseBillingAlert } from './billing-alert';

@Injectable()
export class BillingNotificationsService {
  private running=false;
  constructor(private readonly prisma:PrismaService,private readonly mail:MailService,private readonly config:ConfigService){}
  private allowed(orgId:string){return this.config.get('BILLING_EMAIL_ENABLED')==='true'&&String(this.config.get('BILLING_EMAIL_ORGANIZATION_IDS','')).split(',').map(s=>s.trim()).includes(orgId);}
  async dispatch(orgId:string,id:string){
    if(!this.allowed(orgId))return {sent:false,disabled:true};
    const token=randomUUID();
    const job=await this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const op=await tx.billingOperation.findFirst({where:{id,organizationId:orgId,kind:'BILLING_EMAIL'}});
      if(!op||!['PENDING','UNKNOWN'].includes(op.status)||op.leaseUntil&&op.leaseUntil>new Date()||op.nextAttemptAt&&op.nextAttemptAt>new Date())return null;
      if(op.attempts>=8||Date.now()-op.createdAt.getTime()>23*3600000){await tx.billingOperation.update({where:{id},data:{status:'FAILED',error:'REVIEW_REQUIRED',leaseToken:null,leaseUntil:null}});await raiseBillingAlert(tx,orgId,id,'BILLING_EMAIL_REVIEW_REQUIRED');return null;}
      const p=op.payload as any;
      const member=await tx.membership.findFirst({where:{organizationId:orgId,userId:p.userId,status:'ACTIVE',user:{emailVerifiedAt:{not:null},status:'NORMAL'},roles:{some:{role:{key:{in:['OWNER','FINANCE']},status:'NORMAL'}}}},select:{user:{select:{email:true}}}});
      const invoice=await tx.billingInvoice.findFirst({where:{organizationId:orgId,externalId:p.invoiceId}});
      const recipients=String(this.config.get('BILLING_EMAIL_RECIPIENTS','')).split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
      const eligible=member&&recipients.includes(member.user.email.toLowerCase())&&invoice&&(p.event==='PAYMENT_FAILED'?invoice.status==='open'&&invoice.amountDue>0:p.event==='PAYMENT_RECOVERED'&&invoice.status==='paid');
      if(!eligible){await tx.billingOperation.update({where:{id},data:{status:'CANCELED',result:{state:'STALE_OR_RECIPIENT_REMOVED'},leaseToken:null,leaseUntil:null}});await tx.operLog.create({data:{organizationId:orgId,title:'取消过期计费通知',action:'billing:email_canceled',resourceType:'BillingOperation',resourceId:id,traceId:`email:${id}`,beforeValue:{status:op.status},afterValue:{status:'CANCELED'}}});return null;}
      await tx.billingOperation.update({where:{id},data:{leaseToken:token,leaseUntil:new Date(Date.now()+120000),attempts:{increment:1}}});
      return {op,to:member.user.email,event:p.event,invoiceId:p.invoiceId};
    });
    if(!job)return {sent:false};
    try{
      const receipt=await this.mail.sendBillingNotice(job.to,job.event,job.invoiceId,`billing-email:${id}`);
      if(receipt.provider!=='resend'||!receipt.id)throw Error('EMAIL_NOT_ACCEPTED');
      const finalized=await this.prisma.withOrg(orgId,async tx=>{
        const saved=await tx.billingOperation.updateMany({where:{id,organizationId:orgId,leaseToken:token},data:{status:'SUCCEEDED',externalId:receipt.id,result:{state:'PROVIDER_ACCEPTED',provider:'resend'},error:null,leaseToken:null,leaseUntil:null,nextAttemptAt:null}});
        if(saved.count){await tx.billingOperation.updateMany({where:{organizationId:orgId,key:`alert:${id}`,kind:'ALERT',status:'PENDING'},data:{status:'SUCCEEDED',result:{state:'RESOLVED'}}});await tx.operLog.create({data:{organizationId:orgId,title:'计费邮件已受理',action:'billing:email_accepted',resourceType:'BillingOperation',resourceId:id,traceId:`email:${id}`,beforeValue:{status:job.op.status},afterValue:{state:'PROVIDER_ACCEPTED',providerId:receipt.id}}});}return saved.count===1;
      });
      return {sent:finalized,accepted:true};
    }catch{
      await this.prisma.withOrg(orgId,async tx=>{
        const attempt=job.op.attempts+1;
        const saved=await tx.billingOperation.updateMany({where:{id,organizationId:orgId,leaseToken:token},data:{status:attempt>=8?'FAILED':'UNKNOWN',leaseToken:null,leaseUntil:null,nextAttemptAt:new Date(Date.now()+Math.min(1800000,30000*2**(attempt-1))),error:'邮件渠道未确认受理；保留原幂等任务'}});
        if(saved.count)await raiseBillingAlert(tx,orgId,id,'BILLING_EMAIL_FAILED');
      });return {sent:false,queued:true};
    }
  }
  async retry(orgId:string,id:string,actor:{id:string;traceId:string}){
    await this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const op=await tx.billingOperation.findFirst({where:{id,organizationId:orgId,kind:'BILLING_EMAIL'}});
      if(!op)throw new NotFoundException('邮件任务不存在');
      if(['SUCCEEDED','CANCELED'].includes(op.status))return;
      if(op.leaseUntil&&op.leaseUntil>new Date()||Date.now()-op.createdAt.getTime()>23*3600000)throw new ConflictException('邮件正在处理或超出安全重试窗口，请人工核对');
      await tx.billingOperation.update({where:{id},data:{status:'PENDING',attempts:0,nextAttemptAt:new Date()}});
      await tx.operLog.create({data:{organizationId:orgId,actorId:actor.id,title:'重试计费邮件',action:'billing:email_retry',resourceType:'BillingOperation',resourceId:id,traceId:actor.traceId,beforeValue:{status:op.status},afterValue:{status:'PENDING'}}});
    });return this.dispatch(orgId,id);
  }
  async flush(orgId:string){
    if(!this.allowed(orgId))return {scanned:0};
    const jobs=await this.prisma.withOrg(orgId,tx=>tx.billingOperation.findMany({where:{organizationId:orgId,kind:'BILLING_EMAIL',status:{in:['PENDING','UNKNOWN']},OR:[{nextAttemptAt:null},{nextAttemptAt:{lte:new Date()}}]},orderBy:{createdAt:'asc'},take:10}));
    for(const job of jobs)await this.dispatch(orgId,job.id);return {scanned:jobs.length};
  }
  @Cron(CronExpression.EVERY_MINUTE)
  async tick(){
    if(this.running||this.config.get('BILLING_EMAIL_ENABLED')!=='true')return;
    this.running=true;try{for(const orgId of String(this.config.get('BILLING_EMAIL_ORGANIZATION_IDS','')).split(',').map(s=>s.trim()).filter(Boolean))await this.flush(orgId);}finally{this.running=false;}
  }
}
