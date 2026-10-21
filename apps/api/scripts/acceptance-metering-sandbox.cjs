/* Independent Stripe Test resources. Stages are resumable; no Live keys or real cards. */
const fs=require('node:fs'),Stripe=require('stripe');
const {PrismaService}=require('../dist/prisma/prisma.service');
const stage=process.argv[2]||'setup',file='/config/metering-sandbox-state.json';
async function main(){
 if(!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY??'')||process.env.ALLOW_LIVE_BILLING==='true')throw Error('Stripe Test only');
 const access=require('dotenv').parse(fs.readFileSync('/config/sandbox-access.env'));
 const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:15000,maxNetworkRetries:1}),db=new PrismaService();
 const base=process.env.BILLING_ACCEPTANCE_API||'https://billing-api.purelamp.uk/api/v1';let token;
 async function call(route,method='GET',body,org){const r=await fetch(base+route,{method,headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...(org?{'x-organization-id':org}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});const d=await r.json();if(!r.ok)throw Error(route+' HTTP '+r.status+' '+JSON.stringify(d));return d;}
 const save=s=>fs.writeFileSync(file,JSON.stringify(s,null,2),{mode:0o600});
 try{
 token=(await call('/auth/login','POST',{email:access.SANDBOX_ADMIN_EMAIL,password:access.SANDBOX_ADMIN_PASSWORD})).accessToken;
 let s=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):null;
 if(stage==='setup'){
  if(s?.subscriptionId){console.log(JSON.stringify(s));return;}
  if(s?.createdAt&&Date.now()-Date.parse(s.createdAt)>23*3600000)throw Error('Incomplete setup exceeded safe idempotency window; manual review required');
  const me=await call('/users/me');if(!me.isPlatformAdmin)throw Error('Platform admin required');
  const org=s?{id:s.orgId}:await call('/organizations','POST',{name:'Metering MR1 Test Clock Sandbox'});
  s=s??{createdAt:new Date().toISOString(),orgId:org.id,code:'SANDBOX_USAGE_MR1',expectedQuantity:3,unitMinor:10,fixedMinor:100,status:'SETUP_STARTED'};save(s);
  const product=await stripe.products.create({name:'Billing Platform MR1 API usage · Test',metadata:{application:'billing-platform',environment:'sandbox'}},{idempotencyKey:'billing:mr1:product'});
  const meter=await stripe.billing.meters.create({display_name:'Billing MR1 successful API calls',event_name:'billing_mr1_api_calls',default_aggregation:{formula:'sum'},customer_mapping:{type:'by_id',event_payload_key:'stripe_customer_id'},value_settings:{event_payload_key:'value'}},{idempotencyKey:'billing:mr1:meter'});
  s.meterId=meter.id;s.eventName=meter.event_name;save(s);
  const fixed=await stripe.prices.create({product:product.id,currency:'usd',unit_amount:s.fixedMinor,recurring:{interval:'month'}},{idempotencyKey:'billing:mr1:fixed'});
  const usage=await stripe.prices.create({product:product.id,currency:'usd',unit_amount:s.unitMinor,recurring:{interval:'month',usage_type:'metered',meter:meter.id}},{idempotencyKey:'billing:mr1:usage'});
  s.fixedPriceId=fixed.id;s.usagePriceId=usage.id;save(s);
  const catalog=await call('/admin/billing/plans','GET',null,org.id);
  const plan=catalog.find(p=>p.code===s.code)??await call('/admin/billing/plans','POST',{code:s.code,name:'沙箱API混合计费',purchaseMode:'RECURRING',monthlyMinor:s.fixedMinor,yearlyMinor:0,currency:'usd',seatsIncluded:3,aiCredits:10000,maxProjects:10,storageGb:3,features:{audit:true},trialDays:0,seatBased:false,pricingMode:'MIXED',stripeMonthlyPriceId:fixed.id,usageUnitAmount:0,meters:[{key:'api_calls',source:'server',priceId:usage.id,eventName:meter.event_name,unitAmount:s.unitMinor}]},org.id);
  s.planId=plan.id;save(s);if(plan.publication==='DRAFT')await call('/admin/billing/plans/'+plan.id+'/publish','POST',{},org.id);
  const clock=s.clockId?await stripe.testHelpers.testClocks.retrieve(s.clockId):await stripe.testHelpers.testClocks.create({frozen_time:Math.floor(Date.now()/1000)-60,name:'Billing MR1 metering acceptance'});
  s.clockId=clock.id;save(s);
  const customer=s.customerId?await stripe.customers.retrieve(s.customerId):await stripe.customers.create({name:'Billing MR1 isolated test customer',test_clock:clock.id,metadata:{application:'billing-platform',organizationId:org.id}},{idempotencyKey:'billing:mr1:customer:'+org.id});
  s.clockId=clock.id;s.customerId=customer.id;save(s);
  const pm=await stripe.paymentMethods.attach('pm_card_visa',{customer:customer.id});await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:pm.id}});
  await db.withOrg(org.id,tx=>tx.organization.update({where:{id:org.id},data:{stripeCustomerId:customer.id}}));
  const sub=await stripe.subscriptions.create({customer:customer.id,items:[{price:fixed.id},{price:usage.id}],metadata:{organizationId:org.id,application:'billing-platform'}},{idempotencyKey:'billing:mr1:subscription:'+org.id});
  s.subscriptionId=sub.id;s.periodStart=sub.items.data[0].current_period_start;s.periodEnd=sub.items.data[0].current_period_end;s.status='READY_FOR_BUSINESS_USAGE';save(s);
  console.log(JSON.stringify(s));return;
 }
 if(!s?.subscriptionId)throw Error('Finish setup first');
 if(stage==='recovery'){
  const data=await call('/admin/billing/recovery','GET',null,s.orgId);
  const operations=data.operations.map(o=>({id:o.id,organizationId:o.organizationId,key:o.key,kind:o.kind,status:o.status,attempts:o.attempts}));
  const checks=[{name:'deployed recovery worker enabled',pass:data.workerEnabled===true},{name:'automatic periodic reconciliation completed against real Stripe Test',pass:operations.some(o=>o.kind==='RECONCILE'&&o.status==='SUCCEEDED')},{name:'signed provider callbacks durably received and completed',pass:operations.some(o=>o.kind==='WEBHOOK'&&o.status==='SUCCEEDED')},{name:'dashboard remains organization-scoped',pass:operations.every(o=>o.organizationId===s.orgId)},{name:'no unresolved recovery alerts for this test organization',pass:data.openAlerts===0}];
  const result={status:checks.every(c=>c.pass)?'passed':'pending',basis:'deployed public API and actual automatic worker; fault-injection recovery and fencing covered separately by isolated HTTP acceptance',verifiedAt:new Date().toISOString(),orgId:s.orgId,openAlerts:data.openAlerts,operations,checks};
  fs.writeFileSync('/config/recovery-online-acceptance.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
 }
 if(stage==='record'){
  const snapshot=await call('/admin/billing/snapshot','GET',null,s.orgId);
  if(!snapshot.subscriptions.some(x=>x.externalId===s.subscriptionId&&x.status==='ACTIVE'))throw Error('Await real subscription webhook before recording usage');
  let rows=await db.withOrg(s.orgId,tx=>tx.billingOperation.findMany({where:{organizationId:s.orgId,kind:'METER'}}));
  while(rows.length<s.expectedQuantity){await call('/projects','GET',null,s.orgId);rows=await db.withOrg(s.orgId,tx=>tx.billingOperation.findMany({where:{organizationId:s.orgId,kind:'METER'}}));}
  if(rows.length!==s.expectedQuantity)throw Error('Unexpected extra business usage');
  s.operationIds=rows.map(o=>o.id);s.status='AWAITING_AUTOMATIC_WORKER';save(s);console.log(JSON.stringify(s));return;
 }
 if(stage==='aggregation'){
  const rows=await db.withOrg(s.orgId,tx=>tx.billingOperation.findMany({where:{organizationId:s.orgId,kind:'METER'}}));
  const end=Math.ceil(Date.now()/60000)*60;
  const summaries=await stripe.billing.meters.listEventSummaries(s.meterId,{customer:s.customerId,start_time:Math.floor(s.periodStart/60)*60,end_time:end});
  const quantity=summaries.data.reduce((n,x)=>n+x.aggregated_value,0);
  s.submitted=rows.filter(o=>o.status==='SUBMITTED').length;s.aggregatedQuantity=quantity;
  if(s.submitted===s.expectedQuantity&&quantity===s.expectedQuantity)s.status='AGGREGATED';save(s);console.log(JSON.stringify(s));return;
 }
 if(stage==='advance'){
  if(s.status!=='AGGREGATED'&&s.status!=='CLOCK_ADVANCING')throw Error('Meter aggregation must match before issuing invoice');
  let clock=await stripe.testHelpers.testClocks.retrieve(s.clockId);
  if(clock.status==='ready'&&clock.frozen_time<s.periodEnd+7200)clock=await stripe.testHelpers.testClocks.advance(s.clockId,{frozen_time:s.periodEnd+7200});
  s.status='CLOCK_ADVANCING';save(s);console.log(JSON.stringify({clockId:clock.id,status:clock.status}));return;
 }
 if(stage==='verify'){
  const clock=await stripe.testHelpers.testClocks.retrieve(s.clockId);if(clock.status!=='ready'){console.log(JSON.stringify({status:'WAIT_CLOCK'}));return;}
  const sub=await stripe.subscriptions.retrieve(s.subscriptionId),invoiceId=typeof sub.latest_invoice==='string'?sub.latest_invoice:sub.latest_invoice.id;
  let invoice=await stripe.invoices.retrieve(invoiceId);
  if(invoice.status==='draft')invoice=await stripe.invoices.finalizeInvoice(invoice.id);
  if(invoice.status==='open')invoice=await stripe.invoices.pay(invoice.id);
  const expected=s.fixedMinor+s.expectedQuantity*s.unitMinor;
  const snapshot=await call('/admin/billing/snapshot','GET',null,s.orgId),local=snapshot.invoices.find(i=>i.externalId===invoice.id);
  const date=new Date(invoice.created*1000),from=new Date(date.getTime()-86400000).toISOString().slice(0,10),to=new Date(date.getTime()+86400000).toISOString().slice(0,10);
  const report=await call('/admin/billing/revenue?from='+from+'&to='+to,'GET',null,s.orgId);
  const checks=[{name:'three authorized project-list requests persisted one event each',pass:s.operationIds?.length===3},{name:'automatic allowlisted worker submitted three unique events',pass:s.submitted===3},{name:'Stripe asynchronously aggregated exactly three calls',pass:s.aggregatedQuantity===3},{name:'real renewal invoice charged base plus measured usage',pass:invoice.status==='paid'&&invoice.amount_paid===expected&&invoice.currency==='usd'&&invoice.lines.data.some(l=>l.quantity===3&&l.amount===30)},{name:'real webhook synchronized paid invoice and active subscription',pass:local?.amountPaid===expected&&local.paymentStatus==='paid'&&snapshot.subscriptions.some(x=>x.externalId===sub.id&&x.status==='ACTIVE')&&snapshot.events.some(e=>e.type==='invoice.paid'&&e.processed)},{name:'financial export matches real measured payment',pass:report.rows.some(r=>r.type==='PAYMENT'&&r.invoiceId===invoice.id&&r.grossMinor===expected&&r.status==='MATCHED')}];
  const result={status:checks.every(c=>c.pass)?'passed':'pending-webhook-or-review',basis:'real Stripe Test Meter + automatic worker + Test Clock renewal + real invoice payment + public API and signed webhooks; no manual reconciliation',verifiedAt:new Date().toISOString(),orgId:s.orgId,meterId:s.meterId,subscriptionId:sub.id,invoiceId:invoice.id,expectedQuantity:s.expectedQuantity,paidMinor:invoice.amount_paid,expectedMinor:expected,checks};
  fs.writeFileSync('/config/metering-sandbox-acceptance.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
 }
 throw Error('Unknown stage');
 }finally{await db.$disconnect();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
