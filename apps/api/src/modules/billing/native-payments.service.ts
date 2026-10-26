import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { ChannelConfigService } from './channel-config.service';
import { alipayCanonical, decryptWechat, rsaSign, rsaVerify, verifyWechat, wechatAuthorization } from './native-payments.crypto';
import { expireFixedTerms } from './fixed-term-expiry';

type Provider='wechat'|'alipay';
type Order={id:string;organization_id:string;provider:Provider;revision:number;request_key:string;snapshot:any;state:string;qr_url?:string;transaction_id?:string;paid_at?:Date};
@Injectable()
export class NativePaymentsService {
  constructor(private readonly prisma:PrismaService,private readonly channels:ChannelConfigService,private readonly config:ConfigService){}
  private provider(p:string):Provider{if(p!=='wechat'&&p!=='alipay')throw new BadRequestException('未知直连支付渠道');return p;}
  private enabled(p:Provider,v:Record<string,string>){
    if(v[p==='wechat'?'WECHAT_ENABLED':'ALIPAY_ENABLED']!=='true')throw new ServiceUnavailableException('直连渠道尚未启用');
    if((p==='wechat'||v.ALIPAY_ENV==='live')&&this.config.get('ALLOW_LIVE_BILLING')!=='true')throw new ServiceUnavailableException('当前部署禁止真实扣款；微信直连需要独立真实商户验收环境');
    if((p==='wechat'||v.ALIPAY_ENV==='live')&&this.config.get('ALLOW_NATIVE_LIVE_BILLING')!=='true')throw new ServiceUnavailableException('直连 Live 尚未通过发布验收，需独立启用门槛');
  }
  private async wechat(path:string,method:string,body:any,v:Record<string,string>){
    const raw=body?JSON.stringify(body):'';
    const r=await fetch('https://api.mch.weixin.qq.com'+path,{method,headers:{Authorization:wechatAuthorization(method,path,raw,v),Accept:'application/json','Content-Type':'application/json','Wechatpay-Serial':v.WECHAT_PLATFORM_KEY_ID},...(body?{body:raw}:{}),signal:AbortSignal.timeout(10000)});
    const text=await r.text();
    if(!r.ok)throw new ServiceUnavailableException(`微信支付请求未完成（${r.status}），请用原订单核对`);
    verifyWechat(text,Object.fromEntries(r.headers),v);
    return text?JSON.parse(text):{};
  }
  private async alipay(method:string,body:any,v:Record<string,string>,notify?:string){
    const fields:Record<string,string>={app_id:v.ALIPAY_APP_ID,method,format:'JSON',charset:'utf-8',sign_type:'RSA2',timestamp:new Date().toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'}),version:'1.0',biz_content:JSON.stringify(body),...(notify?{notify_url:notify}:{})};
    // Requests include sign_type in the signed string; callback verification excludes it.
    fields.sign=rsaSign(Object.keys(fields).sort().map(k=>`${k}=${fields[k]}`).join('&'),v.ALIPAY_PRIVATE_KEY);
    const url=v.ALIPAY_ENV==='sandbox'?'https://openapi-sandbox.dl.alipaydev.com/gateway.do':'https://openapi.alipay.com/gateway.do';
    const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded;charset=utf-8'},body:new URLSearchParams(fields),signal:AbortSignal.timeout(10000)});
    const raw=await r.text();
    if(!r.ok)throw new ServiceUnavailableException('支付宝请求未完成，请用原订单核对');
    const key=method.replaceAll('.','_')+'_response',response=JSON.parse(raw);
    // Verify the exact response JSON substring: parsing and reserializing changes signed bytes.
    const start=raw.indexOf('"'+key+'"'), colon=raw.indexOf(':',start), value=extractJsonObject(raw,colon+1);
    if(start<0||!response.sign||!rsaVerify(value,response.sign,v.ALIPAY_PUBLIC_KEY))throw new UnauthorizedException('支付宝响应签名无效');
    const data=response[key];if(data?.code!=='10000')throw new ServiceUnavailableException('支付宝业务请求未完成，请检查签约和原订单状态');
    return data;
  }
  async orders(orgId:string){return this.prisma.withOrg(orgId,tx=>tx.$queryRaw<Order[]>`SELECT id,provider,revision,state,snapshot,qr_url,transaction_id,paid_at FROM bill_native_order WHERE organization_id=${orgId} ORDER BY created_at DESC LIMIT 50`);}
  private async lookup(id:string,orgId?:string){
    if(!/^[a-f0-9]{32}$/.test(id))throw new BadRequestException('订单号无效');
    const rows=orgId?await this.prisma.withOrg(orgId,tx=>tx.$queryRaw<Order[]>`SELECT * FROM bill_native_order WHERE id=${id} AND organization_id=${orgId}`):await this.prisma.$transaction(async tx=>{await tx.$executeRaw`SELECT set_config('app.native_order_lookup',${id},true)`;return tx.$queryRaw<Order[]>`SELECT * FROM bill_native_order WHERE id=${id}`;});
    if(!rows.length)throw new BadRequestException('订单不存在');return rows[0];
  }
  async checkout(p:string,orgId:string,body:{planCode:string;seats:number;key:string},actor:{id:string;traceId:string}){
    const provider=this.provider(p),credentials=await this.channels.credentials(provider),v=credentials.values;this.enabled(provider,v);
    const base=this.config.get<string>('API_PUBLIC_URL','').replace(/\/$/,'');
    if(!/^https:\/\//.test(base))throw new ServiceUnavailableException('需由运维设置 HTTPS API_PUBLIC_URL（不含 /api/v1）');
    const order=await this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id=${orgId} FOR UPDATE`;
      const prior=await tx.$queryRaw<Order[]>`SELECT * FROM bill_native_order WHERE organization_id=${orgId} AND request_key=${body.key}`;
      if(prior.length){if(prior[0].provider!==provider||prior[0].snapshot.planCode!==body.planCode||prior[0].snapshot.quantity!==body.seats)throw new ConflictException('幂等键已用于其他付款');return prior[0];}
      await expireFixedTerms(tx,orgId,actor.traceId);
      const org=await tx.organization.findUniqueOrThrow({where:{id:orgId}});
      if(org.checkoutAttemptId||await tx.subscription.findFirst({where:{organizationId:orgId,provider:{not:'sandbox'},status:{in:['ACTIVE','PAST_DUE']}}}))throw new ConflictException('已有付费权益或待确认支付，请先完成核对');
      const plan=await tx.plan.findUnique({where:{code:body.planCode}});
      if(!plan||plan.status!=='NORMAL'||plan.publication!=='PUBLISHED'||plan.purchaseMode!=='FIXED_TERM'||plan.currency!=='cny')throw new BadRequestException('直连仅支持已发布的人民币固定期限套餐');
      if(!Number.isSafeInteger(body.seats)||body.seats<1||body.seats>1000000||!plan.seatBased&&body.seats!==1)throw new BadRequestException('席位数量无效');
      const seats=plan.seatBased?body.seats:plan.seatsIncluded,amount=plan.termMinor*(plan.seatBased?body.seats:1);
      if(!Number.isSafeInteger(amount)||amount<1||amount>99999999||plan.termDays<1||plan.termDays>1095)throw new BadRequestException('金额或有效期无效');
      if(await tx.membership.count({where:{organizationId:orgId,status:'ACTIVE'}})>seats)throw new ConflictException('购买席位不足');
      const id=randomUUID().replaceAll('-',''),snapshot={planId:plan.id,planCode:plan.code,quantity:body.seats,seats,amount,currency:'cny',termDays:plan.termDays,aiCredits:plan.aiCredits,maxProjects:plan.maxProjects,storageGb:plan.storageGb,features:plan.features};
      await tx.$executeRaw`INSERT INTO bill_native_order(id,organization_id,provider,revision,request_key,snapshot) VALUES(${id},${orgId},${provider},${credentials.revision},${body.key},${JSON.stringify(snapshot)}::jsonb)`;
      await tx.organization.update({where:{id:orgId},data:{checkoutProvider:provider,checkoutAttemptId:id,checkoutPlanKey:plan.code,checkoutExpiresAt:null}});
      await tx.operLog.create({data:{organizationId:orgId,actorId:actor.id,title:'直连固定期限支付意图',action:'billing:native_checkout',resourceType:'NativeOrder',resourceId:id,traceId:actor.traceId,afterValue:{provider,amount,seats,revision:credentials.revision}}});
      return {id,organization_id:orgId,provider,revision:credentials.revision,request_key:body.key,snapshot,state:'PENDING'} as Order;
    });
    if(order.state!=='PENDING')return {id:order.id,state:order.state,qrUrl:order.qr_url,message:'已有订单，请同步；结果未知时不会重新下单'};
    // Claim before network I/O: concurrent retries never submit an extra order.
    const claimed=await this.prisma.withOrg(orgId,tx=>tx.$executeRaw`UPDATE bill_native_order SET state='UNKNOWN' WHERE id=${order.id} AND organization_id=${orgId} AND state='PENDING'`);
    if(!claimed)return {id:order.id,state:'UNKNOWN'};
    const notify=`${base}/api/v1/billing/native/${provider}/webhook/${order.id}`;
    try{
      const frozen=(await this.channels.credentials(provider,order.revision)).values;this.enabled(provider,frozen);
      const data=provider==='wechat'?await this.wechat('/v3/pay/transactions/native','POST',{appid:frozen.WECHAT_APP_ID,mchid:frozen.WECHAT_MCH_ID,description:'固定期限套餐 '+order.snapshot.planCode,out_trade_no:order.id,notify_url:notify,amount:{total:order.snapshot.amount,currency:'CNY'}},frozen):await this.alipay('alipay.trade.precreate',{out_trade_no:order.id,seller_id:frozen.ALIPAY_SELLER_ID,total_amount:(order.snapshot.amount/100).toFixed(2),subject:'固定期限套餐 '+order.snapshot.planCode,timeout_express:'30m'},frozen,notify);
      const qr=data.code_url||data.qr_code;if(typeof qr!=='string'||qr.length>4096)throw new ServiceUnavailableException('渠道未返回付款二维码地址');
      await this.prisma.withOrg(orgId,tx=>tx.$executeRaw`UPDATE bill_native_order SET state='OPEN',qr_url=${qr} WHERE id=${order.id} AND organization_id=${orgId} AND state='UNKNOWN'`);
      return {id:order.id,state:'OPEN',qrUrl:qr};
    }catch{throw new ServiceUnavailableException({code:'NATIVE_PAYMENT_UNKNOWN',message:'下单结果待核对，请保留原订单并同步，不能另建付款'});}
  }
  async webhook(provider:string,id:string,raw:string,headers:Record<string,any>,form:Record<string,string>){
    const order=await this.lookup(id);if(order.provider!==this.provider(provider))throw new BadRequestException('渠道不匹配');
    const v=(await this.channels.credentials(order.provider,order.revision)).values;
    if(order.provider==='wechat'){
      verifyWechat(raw,headers,v);const event=JSON.parse(raw),data=decryptWechat(event.resource,v.WECHAT_API_V3_KEY);
      if(data.out_trade_no!==id||data.mchid!==v.WECHAT_MCH_ID||data.appid!==v.WECHAT_APP_ID)throw new UnauthorizedException('微信通知商户或订单不匹配');
    }else if(form.sign_type!=='RSA2'||form.app_id!==v.ALIPAY_APP_ID||form.seller_id!==v.ALIPAY_SELLER_ID||form.out_trade_no!==id||!rsaVerify(alipayCanonical(form),form.sign,v.ALIPAY_PUBLIC_KEY))throw new UnauthorizedException('支付宝通知签名或商户不匹配');
    await this.reconcile(order.organization_id,id);return order.provider==='alipay'?'success':{code:'SUCCESS',message:'成功'};
  }
  async reconcile(orgId:string,id:string){
    const order=await this.lookup(id,orgId),v=(await this.channels.credentials(order.provider,order.revision)).values;this.enabled(order.provider,v);
    const data=order.provider==='wechat'?await this.wechat(`/v3/pay/transactions/out-trade-no/${id}?mchid=${encodeURIComponent(v.WECHAT_MCH_ID)}`,'GET',null,v):await this.alipay('alipay.trade.query',{out_trade_no:id},v);
    const paid=order.provider==='wechat'?data.trade_state==='SUCCESS':['TRADE_SUCCESS','TRADE_FINISHED'].includes(data.trade_status);
    const closed=order.provider==='wechat'?data.trade_state==='CLOSED':data.trade_status==='TRADE_CLOSED';
    if(order.provider==='wechat'?(data.appid!==v.WECHAT_APP_ID||data.mchid!==v.WECHAT_MCH_ID||data.out_trade_no!==id||data.amount?.total!==order.snapshot.amount||data.amount?.currency!=='CNY'):(data.out_trade_no!==id||(data.seller_id&&data.seller_id!==v.ALIPAY_SELLER_ID)||(data.trans_currency&&data.trans_currency!=='CNY')||decimalMinor(data.total_amount)!==order.snapshot.amount))throw new ConflictException('渠道订单身份或金额不匹配');
    const transaction=order.provider==='wechat'?data.transaction_id:data.trade_no;
    const at=new Date(order.provider==='wechat'?data.success_time:(String(data.send_pay_date).replace(' ','T')+'+08:00'));
    if(paid&&(!transaction||!Number.isFinite(at.getTime())||at.getTime()>Date.now()+300000))throw new ConflictException('付款凭证不完整');
    return this.prisma.withOrg(orgId,async tx=>{
      await tx.$executeRaw`SELECT id FROM org_organization WHERE id=${orgId} FOR UPDATE`;
      const [current]=await tx.$queryRaw<Order[]>`SELECT * FROM bill_native_order WHERE id=${id} AND organization_id=${orgId} FOR UPDATE`;
      if(current.state==='PAID'||current.state==='REFUNDED'||current.state==='REFUND_PENDING')return {id,state:current.state};
      if(closed){await tx.$executeRaw`UPDATE bill_native_order SET state='CLOSED' WHERE id=${id} AND organization_id=${orgId}`;await tx.organization.updateMany({where:{id:orgId,checkoutAttemptId:id},data:{checkoutAttemptId:null,checkoutProvider:null}});return {id,state:'CLOSED'};}
      if(!paid)return {id,state:current.state};
      if(await tx.subscription.findFirst({where:{organizationId:orgId,provider:{not:'sandbox'},status:{in:['ACTIVE','PAST_DUE']}}}))throw new ConflictException('已有其他付费权益，保留付款并等待人工对账');
      const s=current.snapshot,end=new Date(at.getTime()+s.termDays*86400000),active=end>new Date();
      await tx.subscription.create({data:{organizationId:orgId,externalId:`${order.provider}:${id}`,provider:`${order.provider}_fixed_term`,providerStatus:active?'paid':'expired',planId:s.planId,seats:s.seats,status:active?'ACTIVE':'CANCELED',cancelAtPeriodEnd:true,currentPeriodStart:at,currentPeriodEnd:end}});
      if(active){
        await tx.subscription.updateMany({where:{organizationId:orgId,provider:'sandbox',status:{in:['ACTIVE','PAST_DUE']}},data:{status:'CANCELED'}});
        const entitlement={planId:s.planId,seatsIncluded:s.seats,aiCreditsTotal:s.aiCredits,aiCreditsUsed:0,maxProjects:s.maxProjects,storageGb:s.storageGb,features:s.features};
        await tx.entitlement.upsert({where:{organizationId:orgId},create:{organizationId:orgId,...entitlement},update:entitlement});
        await tx.organization.update({where:{id:orgId},data:{planId:s.planId}});
      }
      await tx.billingInvoice.create({data:{organizationId:orgId,externalId:`${order.provider}:${id}`,currency:'cny',subtotal:s.amount,total:s.amount,amountPaid:s.amount,amountDue:0,status:'paid',paymentStatus:'paid',createdAt:at,details:[{provider:order.provider,transactionId:transaction,orderId:id}]}});
      await tx.$executeRaw`UPDATE bill_native_order SET state='PAID',transaction_id=${transaction},paid_at=${at} WHERE id=${id} AND organization_id=${orgId}`;
      await tx.organization.updateMany({where:{id:orgId,checkoutAttemptId:id},data:{checkoutAttemptId:null,checkoutProvider:null}});
      await tx.operLog.create({data:{organizationId:orgId,title:'直连付款核对完成',action:'billing:native_paid',resourceType:'NativeOrder',resourceId:id,traceId:`native:${id}`,afterValue:{state:'PAID',amount:s.amount,transaction}}});
      return {id,state:'PAID',periodEnd:end};
    });
  }
}
export function decimalMinor(value:unknown){if(typeof value!=='string'||!/^\d{1,8}(\.\d{1,2})?$/.test(value))return -1;const [a,b='']=value.split('.');return Number(a)*100+Number(b.padEnd(2,'0'));}
export function extractJsonObject(raw:string,start:number){
  while(/\s/.test(raw[start]||'')&&start<raw.length)start++;
  if(raw[start]!=='{')throw new UnauthorizedException('支付宝响应格式无效');
  let depth=0,string=false,escaped=false;
  for(let i=start;i<raw.length;i++){const c=raw[i];if(string){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')string=false;}else if(c==='"')string=true;else if(c==='{')depth++;else if(c==='}'&&--depth===0)return raw.slice(start,i+1);}
  throw new UnauthorizedException('支付宝响应格式无效');
}
