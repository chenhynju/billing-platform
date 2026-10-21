import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { StripeBillingService } from './stripe.service';
import { ChangePreviewDto } from './dto/platform-billing.dto';
import { BillingActor } from './platform-billing.service';
import { metersOf } from './pricing';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const json=(value:unknown)=>JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
const base=(sub:any)=>hash({id:sub.id,status:sub.status,items:sub.items.data.map((i:any)=>({id:i.id,price:i.price.id,quantity:i.quantity??null,start:i.current_period_start,end:i.current_period_end})),cancel:sub.cancel_at_period_end});

@Injectable()
export class SubscriptionChangesService {
  constructor(private readonly prisma:PrismaService,private readonly stripe:StripeBillingService){}
  async preview(orgId:string,dto:ChangePreviewDto,actor:BillingActor){
    const fingerprint=hash(dto);
    const setup=await this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const prior=await tx.billingOperation.findUnique({where:{organizationId_key:{organizationId:orgId,key:dto.key}}});
      if(prior){if(prior.kind!=='CHANGE'||prior.fingerprint!==fingerprint)throw new ConflictException('变更请求键已绑定其他参数');return {prior};}
      const sub=await tx.subscription.findFirst({where:{organizationId:orgId,provider:'stripe',status:'ACTIVE'},include:{plan:true}});
      const plan=await tx.plan.findUnique({where:{code:dto.planCode}});
      const org=await tx.organization.findUniqueOrThrow({where:{id:orgId}});
      if(!sub?.externalId||!org.stripeCustomerId||!plan||plan.publication!=='PUBLISHED'||plan.status!=='NORMAL')throw new BadRequestException('需要有效Stripe订阅及已发布目标套餐');
      if(plan.purchaseMode==='FIXED_TERM')throw new BadRequestException('固定期限套餐不参与周期订阅变更');
      if(sub.plan.currency!==plan.currency||sub.plan.pricingMode==='METERED'||plan.pricingMode==='METERED')throw new BadRequestException('首版变更仅支持同币种且具有固定价格的订阅');
      if(!plan.seatBased&&dto.seats!==1)throw new BadRequestException('非席位套餐的计费数量必须为1');
      const [members,projects]=await Promise.all([tx.membership.count({where:{organizationId:orgId,status:'ACTIVE'}}),tx.project.count({where:{organizationId:orgId,status:{not:'ARCHIVED'}}})]);
      if(members>(plan.seatBased?dto.seats:plan.seatsIncluded)||projects>plan.maxProjects)throw new ConflictException('目标套餐低于当前成员数或项目数，需先整理资源');
      const price=dto.interval==='yearly'?plan.stripeYearlyPriceId:plan.stripeMonthlyPriceId;
      if(!price)throw new BadRequestException('目标周期没有固定价格');
      if(dto.timing==='now'&&JSON.stringify(metersOf(sub.plan).map(m=>m.priceId).sort())!==JSON.stringify(metersOf(plan).map(m=>m.priceId).sort()))throw new BadRequestException('计量维度改变请使用到期变更');
      return {sub,plan,org,price};
    });
    if(setup.prior)return setup.prior;
    const {sub,plan,org,price}=setup;
    const remote=await this.stripe.client().subscriptions.retrieve(sub!.externalId!);
    const customer=typeof remote.customer==='string'?remote.customer:remote.customer.id;
    if(customer!==org!.stripeCustomerId||remote.status!=='active'||remote.schedule||remote.pending_update||remote.cancel_at_period_end||remote.discounts?.length||remote.default_tax_rates?.length||remote.automatic_tax?.enabled)throw new ConflictException('当前订阅含试用、待支付变更、取消、Schedule或税费折扣，请先在Portal处理');
    const fixed=remote.items.data.find(i=>i.price.recurring?.usage_type!=='metered');
    if(!fixed)throw new ConflictException('没有可变更的固定订阅项');
    if(dto.timing==='now'&&fixed.price.recurring?.interval!==(dto.interval==='monthly'?'month':'year'))throw new BadRequestException('跨月/年周期切换请使用到期变更');
    const prorationDate=Math.floor(Date.now()/1000);
    const preview=dto.timing==='now'?await this.stripe.client().invoices.createPreview({customer:customer,subscription:remote.id,subscription_details:{items:[{id:fixed.id,price:price!,quantity:plan!.seatBased?dto.seats:1}],proration_date:prorationDate,proration_behavior:'always_invoice'}}):null;
    return this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const prior=await tx.billingOperation.findUnique({where:{organizationId_key:{organizationId:orgId,key:dto.key}}});
      if(prior){if(prior.fingerprint!==fingerprint||prior.kind!=='CHANGE')throw new ConflictException('变更请求键冲突');return prior;}
      const op=await tx.billingOperation.create({data:{organizationId:orgId,key:dto.key,kind:'CHANGE',fingerprint,payload:json({dto,subscriptionId:remote.id,customerId:customer,targetPlanId:plan!.id,price,quantity:plan!.seatBased?dto.seats:1,fixedItemId:fixed.id,base:base(remote),prorationDate,expiresAt:Date.now()+15*60000,periodEnd:fixed.current_period_end,targetMeters:metersOf(plan!),currentItems:remote.items.data.map(i=>({price:i.price.id,...(i.price.recurring?.usage_type==='metered'?{}:{quantity:i.quantity??1})})),periodStart:fixed.current_period_start}),result:json({state:'PREVIEW',amountDue:preview?.amount_due??null,total:preview?.total??null,currency:plan!.currency,timing:dto.timing,note:dto.timing==='period_end'?'到期生效；此预览不生成账单或提前降级':'确认可能产生差额账单'})}});
      await tx.operLog.create({data:{organizationId:orgId,actorId:actor.id,traceId:actor.traceId,title:'订阅变更预览',action:'billing:change_preview',resourceType:'BillingOperation',resourceId:op.id,afterValue:op.result as Prisma.InputJsonValue}});
      return op;
    });
  }
  async confirm(orgId:string,id:string,actor:BillingActor){
    const token=randomUUID();
    const op=await this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id = ${orgId} FOR UPDATE`;
      const row=await tx.billingOperation.findFirstOrThrow({where:{id,organizationId:orgId,kind:'CHANGE'}});
      if(['SUCCEEDED','SUBMITTED','FAILED','CANCELED'].includes(row.status))return row;
      if(row.leaseUntil&&row.leaseUntil>new Date())throw new ConflictException('原变更正在处理，请稍后刷新');
      const p=row.payload as any;
      if(row.status==='PENDING'&&Date.now()>p.expiresAt)throw new ConflictException('预览已过期，请生成新的预览');
      if(Date.now()-row.createdAt.getTime()>23*3600000)throw new ConflictException('原请求超出安全重试窗口，请先人工核对渠道');
      const plan=await tx.plan.findUniqueOrThrow({where:{id:p.targetPlanId}});
      if(plan.publication!=='PUBLISHED'||plan.status!=='NORMAL')throw new ConflictException('目标套餐不再可用');
      const [members,projects]=await Promise.all([tx.membership.count({where:{organizationId:orgId,status:'ACTIVE'}}),tx.project.count({where:{organizationId:orgId,status:{not:'ARCHIVED'}}})]);
      if(members>(plan.seatBased?p.quantity:plan.seatsIncluded)||projects>plan.maxProjects)throw new ConflictException('资源用量已超过目标套餐，不能提交');
      const updated=await tx.billingOperation.update({where:{id},data:{leaseToken:token,leaseUntil:new Date(Date.now()+120000),attempts:{increment:1}}});
      await tx.operLog.create({data:{organizationId:orgId,actorId:actor.id,traceId:actor.traceId,title:'确认订阅变更',action:'billing:change_confirm',resourceType:'BillingOperation',resourceId:id,afterValue:{attempt:updated.attempts}}});return updated;
    });
    if(op.leaseToken!==token)return op;
    const p=op.payload as any;const client=this.stripe.client();
    try{
      const current=await client.subscriptions.retrieve(p.subscriptionId);
      const customer=typeof current.customer==='string'?current.customer:current.customer.id;
      if(customer!==p.customerId)throw new ConflictException('渠道订阅归属不一致');
      const already=current.items.data.some(i=>i.price.id===p.price&&i.quantity===p.quantity);
      let result:any,status='SUBMITTED';
      if(p.dto.timing==='now'){
        if(current.schedule||current.pending_update&&op.status!=='UNKNOWN')throw new ConflictException('渠道存在其他变更');
        if(base(current)!==p.base&&!already)throw new ConflictException('订阅状态已改变，需要重新预览');
        const changed=already?current:await client.subscriptions.update(current.id,{items:[{id:p.fixedItemId,price:p.price,quantity:p.quantity}],proration_date:p.prorationDate,proration_behavior:'always_invoice',payment_behavior:'pending_if_incomplete'},{idempotencyKey:`change:${id}`});
        result={state:changed.pending_update?'PAYMENT_PENDING':'APPLIED',subscriptionId:changed.id,pendingExpiresAt:changed.pending_update?.expires_at??null};
        await this.stripe.reconcile(orgId);
        if(!changed.pending_update)status='SUCCEEDED';
      }else{
        if(base(current)!==p.base||current.pending_update)throw new ConflictException('订阅状态已改变，需要重新预览');
        let schedule;
        const createSchedule=()=>client.subscriptionSchedules.create({from_subscription:current.id},{idempotencyKey:`change:${id}:schedule:v2`});
        if(current.schedule){
          schedule=await client.subscriptionSchedules.retrieve(typeof current.schedule==='string'?current.schedule:current.schedule.id);
          const owned=schedule.metadata.billingOperationId===id&&schedule.metadata.organizationId===orgId;
          if(!owned){
            if(schedule.metadata.billingOperationId||schedule.metadata.organizationId)throw new ConflictException('已有其他Schedule，不覆盖');
            // A lost create response must be proven by the original idempotent request.
            if(op.externalId!==schedule.id&&(op.status!=='UNKNOWN'||(await createSchedule()).id!==schedule.id))throw new ConflictException('无法确认Schedule归属，不覆盖');
          }
        }else schedule=await createSchedule();
        const saved=await this.prisma.withOrg(orgId,tx=>tx.billingOperation.updateMany({where:{id,organizationId:orgId,leaseToken:token},data:{externalId:schedule.id}}));
        if(saved.count!==1)throw new ConflictException('变更处理租约已失效');
        await client.subscriptionSchedules.update(schedule.id,{metadata:{billingOperationId:id,organizationId:orgId}},{idempotencyKey:`change:${id}:owner`});
        const target=[{price:p.price,quantity:p.quantity},...p.targetMeters.map((m:any)=>({price:m.priceId}))];
        await client.subscriptionSchedules.update(schedule.id,{end_behavior:'release',phases:[{items:p.currentItems,start_date:p.periodStart,end_date:p.periodEnd,proration_behavior:'none'},{items:target,start_date:p.periodEnd,duration:{interval:p.dto.interval==='yearly'?'year':'month',interval_count:1},proration_behavior:'none'}]},{idempotencyKey:`change:${id}:phases:v2`});
        result={state:'SCHEDULED',scheduleId:schedule.id,effectiveAt:p.periodEnd};
      }
      await this.prisma.withOrg(orgId,tx=>tx.billingOperation.updateMany({where:{id,organizationId:orgId,leaseToken:token},data:{status,result:json(result),externalId:result.scheduleId??result.subscriptionId,leaseToken:null,leaseUntil:null,error:null}}));
      return this.prisma.withOrg(orgId,tx=>tx.billingOperation.findFirstOrThrow({where:{id,organizationId:orgId}}));
    }catch(error){await this.prisma.withOrg(orgId,tx=>tx.billingOperation.updateMany({where:{id,organizationId:orgId,leaseToken:token},data:{status:'UNKNOWN',leaseToken:null,leaseUntil:null,error:'结果待核对；重试使用原预览意图'}}));throw error;}
  }
}
