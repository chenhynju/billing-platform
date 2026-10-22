/* Dedicated TEST customers; durable stage state, no Live keys or real payment details. */
const fs=require('node:fs'),Stripe=require('stripe');
const {PrismaService}=require('../dist/prisma/prisma.service');
async function main(){
 if(!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'')||process.env.ALLOW_LIVE_BILLING==='true')throw Error('Test only');
 const client=new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:15000,maxNetworkRetries:1}),db=new PrismaService();
 const path='/config/payment-exceptions-state.json',stage=process.argv[2]||'setup';
 const s=fs.existsSync(path)?JSON.parse(fs.readFileSync(path)):{run:Date.now().toString(36),createdAt:new Date().toISOString(),orgs:{},checks:[]};
 const save=()=>fs.writeFileSync(path,JSON.stringify(s,null,2),{mode:0o600});
 const check=(name,pass)=>{if(!pass)throw Error(name);if(!s.checks.some(c=>c.name===name))s.checks.push({name,pass:true});save();console.log('PASS '+name);};
 const access=require('dotenv').parse(fs.readFileSync('/config/sandbox-access.env'));let token;
 async function call(route,method='GET',body,org){const r=await fetch((process.env.BILLING_TEST_API_BASE||'https://billing-api.purelamp.uk/api/v1')+route,{method,headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...(org?{'x-organization-id':org}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error(route+' HTTP '+r.status);return r.json();}
 const snap=org=>call('/admin/billing/snapshot','GET',null,org);
 const invoiceId=sub=>typeof sub.latest_invoice==='string'?sub.latest_invoice:sub.latest_invoice.id;
 try{
 token=(await call('/auth/login','POST',{email:access.SANDBOX_ADMIN_EMAIL,password:access.SANDBOX_ADMIN_PASSWORD})).accessToken;
 if(stage==='setup'){
  if(Date.now()-Date.parse(s.createdAt)>23*3600000&&!s.setupDone)throw Error('Setup beyond safe idempotency window');
  for(const key of ['dunning','refundSuccess','refundPending','refundFailure']){
   if(!s.orgs[key]){const o=await call('/organizations','POST',{name:'Exception acceptance '+key+' '+s.run});s.orgs[key]={orgId:o.id};save();}
  }
  if(!s.plan){const product=await client.products.create({name:'Exception sandbox '+s.run},{idempotencyKey:'exception:'+s.run+':product'}),price=await client.prices.create({product:product.id,currency:'usd',unit_amount:300,recurring:{interval:'month'}},{idempotencyKey:'exception:'+s.run+':price'});const code=('EXCEPTION_'+s.run).toUpperCase();let plan=(await call('/admin/billing/plans','GET',null,s.orgs.dunning.orgId)).find(p=>p.code===code);if(!plan)plan=await call('/admin/billing/plans','POST',{code,name:'沙箱异常支付演练',currency:'usd',pricingMode:'FIXED',monthlyMinor:300,yearlyMinor:0,usageUnitAmount:0,seatsIncluded:5,aiCredits:100,maxProjects:5,storageGb:1,features:{},benefits:{},stripeMonthlyPriceId:price.id},s.orgs.dunning.orgId);if(plan.publication!=='PUBLISHED')await call('/admin/billing/plans/'+plan.id+'/publish','POST',{},s.orgs.dunning.orgId);s.plan={id:plan.id,code,priceId:price.id};save();}
  for(const [key,o] of Object.entries(s.orgs)){
   if(!o.clockId){o.clockId=(await client.testHelpers.testClocks.create({frozen_time:Math.floor(Date.now()/1000),name:'exception '+key})).id;save();}
   if(!o.customerId){o.customerId=(await client.customers.create({test_clock:o.clockId,metadata:{organizationId:o.orgId,application:'billing-platform'}},{idempotencyKey:'exception:'+s.run+':customer:'+key})).id;save();}
   if(!o.pmId){o.pmId=(await client.paymentMethods.attach(key==='refundPending'?'pm_card_pendingRefund':key==='refundFailure'?'pm_card_refundFail':'pm_card_visa',{customer:o.customerId})).id;save();}
   await client.customers.update(o.customerId,{invoice_settings:{default_payment_method:o.pmId}});
   await db.withOrg(o.orgId,tx=>tx.organization.update({where:{id:o.orgId},data:{stripeCustomerId:o.customerId}}));
   if(!o.subscriptionId){const sub=await client.subscriptions.create({customer:o.customerId,items:[{price:s.plan.priceId}],metadata:{organizationId:o.orgId,application:'billing-platform'}},{idempotencyKey:'exception:'+s.run+':subscription:'+key});o.subscriptionId=sub.id;o.periodEnd=sub.items.data[0].current_period_end;o.initialInvoiceId=invoiceId(sub);save();}
  }
  // Only an already-verified, user-authorized test recipient is attached; never overwrite an account.
  await db.withOrg(s.orgs.dunning.orgId,async tx=>{const user=await tx.user.findUnique({where:{email:'chenhy_nju@163.com'}});if(!user?.emailVerifiedAt){s.recipientVerified=false;save();return;}s.recipientVerified=true;save();const role=await tx.role.findFirstOrThrow({where:{organizationId:s.orgs.dunning.orgId,key:'OWNER'}});await tx.membership.upsert({where:{organizationId_userId:{organizationId:s.orgs.dunning.orgId,userId:user.id}},create:{organizationId:s.orgs.dunning.orgId,userId:user.id,roles:{create:{roleId:role.id}}},update:{}});});
  s.setupDone=true;save();console.log(JSON.stringify({orgs:Object.fromEntries(Object.entries(s.orgs).map(([k,o])=>[k,{orgId:o.orgId,customerId:o.customerId}]))}));return;
 }
 if(!s.setupDone)throw Error('Setup incomplete');
 if(stage==='recipient-status'){const row=await db.withOrg(s.orgs.dunning.orgId,tx=>tx.user.findUnique({where:{email:'chenhy_nju@163.com'},select:{emailVerifiedAt:true}}));console.log(JSON.stringify({recipientVerified:!!row?.emailVerifiedAt}));return;}
 if(stage==='next-renewal'){const o=s.orgs.dunning,sub=await client.subscriptions.retrieve(o.subscriptionId);o.periodEnd=sub.items.data[0].current_period_end;save();return;}
 if(stage==='renew-decline'){
  const o=s.orgs.dunning;if(!o.declineId){o.declineId=(await client.paymentMethods.attach('pm_card_chargeCustomerFail',{customer:o.customerId})).id;save();}await client.subscriptions.update(o.subscriptionId,{default_payment_method:o.declineId});const c=await client.testHelpers.testClocks.retrieve(o.clockId);if(c.status!=='ready')throw Error('WAIT_CLOCK');if(c.frozen_time<o.periodEnd+7200)await client.testHelpers.testClocks.advance(c.id,{frozen_time:o.periodEnd+7200});return;
 }
 if(stage==='verify-decline'){
  const o=s.orgs.dunning,sub=await client.subscriptions.retrieve(o.subscriptionId),i=await client.invoices.retrieve(invoiceId(sub));
  if(i.status==='draft'){await client.invoices.finalizeInvoice(i.id);throw Error('Invoice finalized; wait for payment attempt');}
  if(i.status==='open'&&i.attempt_count===0){try{await client.invoices.pay(i.id);}catch(e){if(e.type!=='StripeCardError')throw e;}throw Error('Decline requested; wait for real callback');}
  const local=await snap(o.orgId);check('EP05 real renewal decline revokes paid status and opens dunning',sub.status==='past_due'&&i.status==='open'&&i.attempt_count>0&&local.subscriptions.some(x=>x.externalId===sub.id&&x.status==='PAST_DUE')&&local.operations.some(x=>x.key==='dunning:'+i.id&&x.status==='PENDING'));o.renewalInvoiceId=i.id;save();return;
 }
 if(stage==='verify-failure-mail'||stage==='verify-recovery-mail'){
  const event=stage==='verify-failure-mail'?'PAYMENT_FAILED':'PAYMENT_RECOVERED',o=s.orgs.dunning,local=await snap(o.orgId);
  const row=local.operations.find(x=>x.kind==='BILLING_EMAIL'&&x.payload.event===event&&x.payload.invoiceId===o.renewalInvoiceId&&x.status==='SUCCEEDED');check('EP03 '+event+' mail accepted once with provider receipt',!!row?.externalId&&row.result.state==='PROVIDER_ACCEPTED');s[event+'EmailId']=row.externalId;save();return;
 }
 if(stage==='settle-renewal'){
  const o=s.orgs.dunning;await client.subscriptions.update(o.subscriptionId,{default_payment_method:o.pmId});const i=await client.invoices.retrieve(o.renewalInvoiceId);if(i.status==='open')await client.invoices.pay(i.id,{payment_method:o.pmId});return;
 }
 if(stage==='verify-recovery'){
  const o=s.orgs.dunning,sub=await client.subscriptions.retrieve(o.subscriptionId),local=await snap(o.orgId);check('EP05 real renewal settlement restores active access and closes dunning',sub.status==='active'&&local.subscriptions.some(x=>x.externalId===sub.id&&x.status==='ACTIVE')&&local.operations.some(x=>x.key==='dunning:'+o.renewalInvoiceId&&x.status==='SUCCEEDED'));return;
 }
 if(stage==='refund'){
  for(const key of ['refundSuccess','refundPending','refundFailure']){const o=s.orgs[key];if(!o.refundOperationId){const local=await snap(o.orgId),invoice=local.invoices.find(x=>x.externalId===o.initialInvoiceId&&x.paymentStatus==='paid');if(!invoice)throw Error('WAIT_PAID_CALLBACK '+key);const dto={key:'exception-refund-'+s.run+'-'+key,invoiceId:invoice.id,amount:100,reason:'requested_by_customer'},op=await call('/admin/billing/refunds','POST',dto,o.orgId);o.refundOperationId=op.id;o.refundId=op.externalId;o.localInvoiceId=invoice.id;save();if(key==='refundPending')check('EP05 asynchronous refund is not prematurely successful',op.status==='PENDING');const replay=await call('/admin/billing/refunds','POST',dto,o.orgId);check('EP05 '+key+' replay returns original refund',replay.id===op.id&&replay.externalId===op.externalId);}}
  const o=s.orgs.refundSuccess;let denied=false;
  try{await call('/admin/billing/refunds','POST',{key:'exception-over-refund-'+s.run,invoiceId:o.localInvoiceId,amount:201,reason:'requested_by_customer'},o.orgId);}catch(e){denied=e.message.includes('HTTP 409');}
  check('EP05 real over-refund request is rejected before channel call',denied);return;
 }
 if(stage==='inspect-refunds'){for(const key of ['refundSuccess','refundPending','refundFailure']){const o=s.orgs[key],r=await client.refunds.retrieve(o.refundId),local=await snap(o.orgId);console.log(JSON.stringify({key,providerStatus:r.status,localStatus:local.operations.find(x=>x.id===o.refundOperationId)?.status,refunded:local.invoices.find(x=>x.externalId===o.initialInvoiceId)?.amountRefunded,reason:r.failure_reason??r.pending_reason??null}));}return;}
 if(stage==='verify-refunds'){
  for(const key of ['refundSuccess','refundPending','refundFailure']){const o=s.orgs[key],remote=await client.refunds.retrieve(o.refundId),local=await snap(o.orgId),op=local.operations.find(x=>x.id===o.refundOperationId),expected=key==='refundFailure'?'failed':'succeeded';check('EP05 '+key+' reaches real terminal provider and local status',remote.status===expected&&op.status===expected.toUpperCase());const invoice=local.invoices.find(x=>x.externalId===o.initialInvoiceId);check('EP06 '+key+' invoice refunded balance matches outcome',invoice.amountRefunded===(expected==='failed'?0:100));if(expected==='failed')check('EP05 late refund failure has operator alert',local.operations.some(x=>x.kind==='ALERT'&&x.payload.sourceId===op.id&&x.status==='PENDING'));}
  return;
 }
 if(stage==='finance'){
  const from=new Date(Date.parse(s.createdAt)-86400000).toISOString().slice(0,10),to=new Date(Date.parse(s.createdAt)+86400000).toISOString().slice(0,10);s.financial={};
  for(const key of ['refundSuccess','refundPending','refundFailure']){const o=s.orgs[key],r=await call('/admin/billing/revenue?from='+from+'&to='+to,'GET',null,o.orgId),expected=key==='refundFailure'?300:200;check('EP06 '+key+' financial gross and refunds reconcile',r.rows.every(x=>x.status==='MATCHED')&&r.rows.reduce((n,x)=>n+(x.grossMinor||0),0)===expected&&r.rows.every(x=>x.payoutStatus==='PAYOUT_UNVERIFIED'));s.financial[key]=r.rows.map(({type,grossMinor,feeMinor,netMinor,status,payoutStatus})=>({type,grossMinor,feeMinor,netMinor,status,payoutStatus}));save();}return;
 }
 if(stage==='verify-mail-delivery'){
  s.mailDelivery={};for(const event of ['PAYMENT_FAILED','PAYMENT_RECOVERED']){const id=s[event+'EmailId'];if(!id)throw Error('Mail acceptance not yet verified');const r=await fetch('https://api.resend.com/emails/'+encodeURIComponent(id),{headers:{authorization:'Bearer '+process.env.RESEND_API_KEY},signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Resend receipt lookup '+r.status);const data=await r.json();check('EP03 '+event+' mail has delivered provider event',data.last_event==='delivered');s.mailDelivery[event]={id,lastEvent:data.last_event};save();}return;
 }
 if(stage==='report'){
  const required=['EP05 real renewal decline revokes paid status and opens dunning','EP05 real renewal settlement restores active access and closes dunning','EP03 PAYMENT_FAILED mail accepted once with provider receipt','EP03 PAYMENT_RECOVERED mail accepted once with provider receipt','EP05 asynchronous refund is not prematurely successful','EP05 real over-refund request is rejected before channel call','EP05 late refund failure has operator alert'];
  for(const key of ['refundSuccess','refundPending','refundFailure'])required.push('EP05 '+key+' replay returns original refund','EP05 '+key+' reaches real terminal provider and local status','EP06 '+key+' invoice refunded balance matches outcome','EP06 '+key+' financial gross and refunds reconcile');
  for(const event of ['PAYMENT_FAILED','PAYMENT_RECOVERED'])required.push('EP03 '+event+' mail has delivered provider event');
  const missing=required.filter(name=>!s.checks.some(c=>c.name===name&&c.pass));
  const result={status:missing.length?'incomplete':'passed',missing,verifiedAt:new Date().toISOString(),basis:'real Stripe Test renewals/refunds, deployed business API and real provider callbacks; Resend acceptance recorded separately from delivered status',checks:s.checks,financial:s.financial,mailDelivery:s.mailDelivery,emailIds:{failure:s.PAYMENT_FAILEDEmailId,recovery:s.PAYMENT_RECOVEREDEmailId},orgs:Object.fromEntries(Object.entries(s.orgs).map(([k,o])=>[k,{orgId:o.orgId,subscriptionId:o.subscriptionId,refundId:o.refundId}]))};fs.writeFileSync('/config/payment-exceptions-acceptance.json',JSON.stringify(result,null,2),{mode:0o600});console.log(JSON.stringify(result));return;
 }
 throw Error('Unknown stage');
 }finally{await db.$disconnect();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
