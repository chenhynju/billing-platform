import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { StripeBillingService } from './stripe.service';
import { BillingActor } from './platform-billing.service';
export function csvCell(value:unknown):string {
  let text=value==null?'':String(value);
  if(typeof value==='string'&&/^[\s]*[=+\-@\t\r]/.test(text))text="'"+text;
  return '"'+text.replace(/"/g,'""')+'"';
}
export function reportWindow(from:string,to:string){const format=/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/;if(typeof from!=='string'||typeof to!=='string'||!format.test(from)||!format.test(to))throw new BadRequestException('日期必须为UTC ISO格式');const a=new Date(from),b=new Date(to);if(!Number.isFinite(a.getTime())||!Number.isFinite(b.getTime())||a.toISOString().slice(0,10)!==from.slice(0,10)||b.toISOString().slice(0,10)!==to.slice(0,10)||b<=a||b.getTime()-a.getTime()>31*86400000)throw new BadRequestException('请选择最长31天的UTC区间[from,to)');return {from:a,to:b};}
@Injectable()
export class RevenueService {
  constructor(private readonly prisma:PrismaService,private readonly stripe:StripeBillingService){}
  async report(orgId:string,from:string,to:string,actor:BillingActor){
    const window=reportWindow(from,to);
    const local=await this.prisma.withOrg(orgId,async tx=>({org:await tx.organization.findUniqueOrThrow({where:{id:orgId}}),invoices:await tx.billingInvoice.findMany({where:{organizationId:orgId,createdAt:{gte:window.from,lt:window.to}},orderBy:{createdAt:'asc'},take:201})}));
    if(!local.org.stripeCustomerId)throw new BadRequestException('客户没有Stripe映射');
    if(local.invoices.length>200)throw new BadRequestException('该区间超过200张发票，请缩小区间');
    const client=this.stripe.client(),rows:Record<string,unknown>[]=[];
    const add=async(invoice:any,kind:string,external:any,balanceRef:any,amount:number,allocation=false)=>{
      const balance=typeof balanceRef==='string'?await client.balanceTransactions.retrieve(balanceRef):balanceRef;
      const flag=allocation?'ALLOCATION_REQUIRED':!balance?'UNSETTLED':balance.currency!==invoice.currency?'CURRENCY_MISMATCH':(balance.amount!==amount||!Number.isSafeInteger(balance.fee)||!Number.isSafeInteger(balance.net)||balance.net!==balance.amount-balance.fee)?'DIFFERENCE':'MATCHED';
      rows.push({invoice:invoice.number??invoice.externalId,invoiceId:invoice.externalId,type:kind,transactionId:external.id,currency:invoice.currency,grossMinor:amount,feeMinor:flag==='MATCHED'?balance.fee:null,netMinor:flag==='MATCHED'?balance.net:null,status:flag,balanceTransactionId:balance?.id??'',payoutStatus:'PAYOUT_UNVERIFIED'});
    };
    for(const invoice of local.invoices){
      const remote=await client.invoices.retrieve(invoice.externalId);
      const customer=typeof remote.customer==='string'?remote.customer:remote.customer?.id;
      if(customer!==local.org.stripeCustomerId)throw new ConflictException('渠道发票归属不一致，停止导出');
      let paid=0,refunded=0;const seen=new Set<string>();
      for await(const payment of client.invoicePayments.list({invoice:invoice.externalId,limit:100})){
        const ref=payment.payment.payment_intent;const id=typeof ref==='string'?ref:ref?.id;
        if(payment.status!=='paid'||!id||seen.has(id))continue;seen.add(id);
        const intent=await client.paymentIntents.retrieve(id,{expand:['latest_charge.balance_transaction']});
        const charge=intent.latest_charge;
        if(!charge||typeof charge==='string'){rows.push({invoice:invoice.number??invoice.externalId,invoiceId:invoice.externalId,type:'PAYMENT',transactionId:id,status:'UNSETTLED',currency:invoice.currency,payoutStatus:'PAYOUT_UNVERIFIED'});continue;}
        const amount=payment.amount_paid??charge.amount_captured;paid+=amount;
        const allocation=amount!==charge.amount_captured;
        await add(invoice,'PAYMENT',charge,charge.balance_transaction,amount,allocation);
        for await(const refund of client.refunds.list({payment_intent:id,limit:100})){
          if(refund.status!=='succeeded')continue;refunded+=refund.amount;
          await add(invoice,'REFUND',refund,refund.balance_transaction,-refund.amount,allocation);
        }
      }
      if(paid!==invoice.amountPaid||refunded!==invoice.amountRefunded||remote.amount_paid!==invoice.amountPaid)rows.push({invoice:invoice.number??invoice.externalId,invoiceId:invoice.externalId,type:'LOCAL_PROVIDER_DIFFERENCE',currency:invoice.currency,grossMinor:paid-invoice.amountPaid,status:'DIFFERENCE',payoutStatus:'PAYOUT_UNVERIFIED'});
      if(!paid&&!refunded)rows.push({invoice:invoice.number??invoice.externalId,invoiceId:invoice.externalId,type:'INVOICE',currency:invoice.currency,grossMinor:0,status:invoice.status==='paid'?'ZERO_INVOICE':'UNPAID',payoutStatus:'PAYOUT_UNVERIFIED'});
    }
    const headings=['invoice','invoiceId','type','transactionId','currency','grossMinor','feeMinor','netMinor','status','balanceTransactionId','payoutStatus'];
    const csv='\uFEFF'+[headings.map(csvCell).join(','),...rows.map(row=>headings.map(key=>csvCell(row[key])).join(','))].join('\r\n');
    await this.prisma.withOrg(orgId,tx=>tx.operLog.create({data:{organizationId:orgId,actorId:actor.id,traceId:actor.traceId,title:'收入核对导出',action:'billing:revenue_export',resourceType:'Organization',resourceId:orgId,afterValue:{from:window.from.toISOString(),to:window.to.toISOString(),basis:'INVOICE_COHORT',invoices:local.invoices.length,rows:rows.length}}}));
    return {basis:'INVOICE_COHORT',asOf:new Date().toISOString(),from:window.from.toISOString(),to:window.to.toISOString(),note:'发票创建区间及其关联收付款截至导出时点；不是现金发生期报表，未核对银行打款。',rows,csv};
  }
}
