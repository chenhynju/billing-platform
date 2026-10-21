/* Resumable Stripe TEST-only acceptance. State/credentials stay in private /config. */
const fs=require('node:fs'),crypto=require('node:crypto'),Stripe=require('stripe');
const {PrismaService}=require('../dist/prisma/prisma.service');
const file='/config/advanced-sandbox-state.json',stage=process.argv[2]||'setup';
async function main(){
 if(!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY??'')||process.env.ALLOW_LIVE_BILLING==='true')throw Error('Stripe Test only');
 const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:15000,maxNetworkRetries:1}),db=new PrismaService();
 const access=require('dotenv').parse(fs.readFileSync('/config/sandbox-access.env'));
 const base='https://billing-api.purelamp.uk/api/v1';let token;
 let s=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):{run:Date.now().toString(36),createdAt:new Date().toISOString(),checks:[],orgs:{},plans:{}};
 const save=()=>fs.writeFileSync(file,JSON.stringify(s,null,2),{mode:0o600});
 const check=(name,ok)=>{if(!ok)throw Error(name);if(!s.checks.some(x=>x.name===name))s.checks.push({name,pass:true});save();console.log('PASS '+name);};
 async function call(route,method='GET',body,org,raw=false){const r=await fetch(base+route,{method,headers:{...(body instanceof FormData?{}:{'content-type':'application/json'}),...(token?{authorization:'Bearer '+token}:{}),...(org?{'x-organization-id':org}:{})},body:body?(body instanceof FormData?body:JSON.stringify(body)):undefined,signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error(route+' HTTP '+r.status+' '+await r.text());return raw?Buffer.from(await r.arrayBuffer()):r.json();}
 const snap=org=>call('/admin/billing/snapshot','GET',null,org);
 const current=org=>call('/organizations/current','GET',null,org);
 const org=key=>s.orgs[key];
 const fixed=sub=>sub.items.data.find(i=>i.price.recurring?.usage_type!=='metered');
 async function clockReady(id){const c=await stripe.testHelpers.testClocks.retrieve(id);if(c.status!=='ready')throw Error('WAIT_CLOCK');return c;}
 async function advance(key,target){const c=await clockReady(org(key).clockId);if(c.frozen_time<target)await stripe.testHelpers.testClocks.advance(c.id,{frozen_time:target});}
 async function paidLatest(subId){const sub=await stripe.subscriptions.retrieve(subId);let i=await stripe.invoices.retrieve(typeof sub.latest_invoice==='string'?sub.latest_invoice:sub.latest_invoice.id);if(i.status==='draft')i=await stripe.invoices.finalizeInvoice(i.id);if(i.status==='open')i=await stripe.invoices.pay(i.id);return i;}
 try{
 token=(await call('/auth/login','POST',{email:access.SANDBOX_ADMIN_EMAIL,password:access.SANDBOX_ADMIN_PASSWORD})).accessToken;
 if(stage==='setup'){
  if(Date.now()-Date.parse(s.createdAt)>23*3600000&&!s.setupDone)throw Error('Incomplete setup needs manual idempotency review');
  for(const key of ['trial','change','couponA','couponB','couponExpiry','backup']){
   if(!org(key)){const o=await call('/organizations','POST',{name:'Billing acceptance '+key+' '+s.run});s.orgs[key]={orgId:o.id};save();}
  }
  const product=await stripe.products.create({name:'Billing advanced acceptance '+s.run,metadata:{application:'billing-platform',environment:'sandbox'}},{idempotencyKey:'adv:'+s.run+':product'});
  const catalog=await call('/admin/billing/plans','GET',null,org('change').orgId);
  for(const [key,amount,seatBased,trialDays] of [['basic',100,true,1],['pro',300,true,0],['coupon',100,false,0]]){
   if(s.plans[key])continue;
   const code=('ACC_'+key+'_'+s.run).toUpperCase();
   const price=await stripe.prices.create({product:product.id,currency:'usd',unit_amount:amount,recurring:{interval:'month'}},{idempotencyKey:'adv:'+s.run+':price:'+key});
   const p=catalog.find(p=>p.code===code)??await call('/admin/billing/plans','POST',{code,name:'Acceptance '+key,monthlyMinor:amount,yearlyMinor:0,currency:'usd',seatsIncluded:3,aiCredits:10000,maxProjects:10,storageGb:3,features:{audit:true},trialDays,seatBased,pricingMode:'FIXED',stripeMonthlyPriceId:price.id,usageUnitAmount:0},org('change').orgId);
   if(p.publication==='DRAFT')await call('/admin/billing/plans/'+p.id+'/publish','POST',{},org('change').orgId);
   s.plans[key]={id:p.id,code,priceId:price.id};save();
  }
  for(const key of ['trial','change','couponA','couponB','couponExpiry']){
   const o=org(key);
   if(['trial','change'].includes(key)&&!o.clockId){o.clockId=(await stripe.testHelpers.testClocks.create({frozen_time:Math.floor(Date.now()/1000),name:'Billing '+key+' '+s.run})).id;save();}
   if(!o.customerId){o.customerId=(await stripe.customers.create({name:'Billing '+key+' '+s.run,...(o.clockId?{test_clock:o.clockId}:{}),metadata:{organizationId:o.orgId,application:'billing-platform'}},{idempotencyKey:'adv:'+s.run+':customer:'+key})).id;save();}
   if(!o.visaId){o.visaId=(await stripe.paymentMethods.attach('pm_card_visa',{customer:o.customerId})).id;save();}
   await stripe.customers.update(o.customerId,{invoice_settings:{default_payment_method:o.visaId}});
   await db.withOrg(o.orgId,tx=>tx.organization.update({where:{id:o.orgId},data:{stripeCustomerId:o.customerId}}));
   if(['trial','change'].includes(key)&&!o.subscriptionId){const sub=await stripe.subscriptions.create({customer:o.customerId,items:[{price:s.plans.basic.priceId,quantity:2}],...(key==='trial'?{trial_period_days:1}:{}),metadata:{organizationId:o.orgId,application:'billing-platform'}},{idempotencyKey:'adv:'+s.run+':subscription:'+key});o.subscriptionId=sub.id;o.trialEnd=sub.trial_end;o.periodEnd=fixed(sub).current_period_end;save();}
  }
  if(!s.coupon){const code=('A25-'+s.run).toUpperCase();const op=await call('/admin/billing/coupons','POST',{key:'adv-coupon-'+s.run,code,percentOff:25,maxRedemptions:1,expiresAt:new Date(Date.now()+86400000).toISOString()},org('couponA').orgId);s.coupon={operationId:op.id,promotionId:op.externalId};save();}
  if(!s.expiryCoupon){const expiresAt=new Date(Date.now()+120000).toISOString();const op=await call('/admin/billing/coupons','POST',{key:'adv-expiry-'+s.run,code:('EXP-'+s.run).toUpperCase(),percentOff:10,maxRedemptions:10,expiresAt},org('couponA').orgId);s.expiryCoupon={promotionId:op.externalId,expiresAt};save();}
  s.setupDone=true;save();console.log(JSON.stringify({stage:'setup',orgs:s.orgs,plans:s.plans}));return;
 }
 if(!s.setupDone)throw Error('Finish setup first');
 if(stage==='trial-advance'){
  const sub=await stripe.subscriptions.retrieve(org('trial').subscriptionId),local=await snap(org('trial').orgId);
  if(!s.checks.some(c=>c.name==='trialing grants configured seats before payment'))check('trialing grants configured seats before payment',sub.status==='trialing'&&local.subscriptions.some(x=>x.externalId===sub.id&&x.providerStatus==='trialing'&&x.seats===2));
  await advance('trial',org('trial').trialEnd+7200);console.log('Trial clock advancing');return;
 }
 if(stage==='trial-verify'){
  await clockReady(org('trial').clockId);const i=await paidLatest(org('trial').subscriptionId),sub=await stripe.subscriptions.retrieve(org('trial').subscriptionId),local=await snap(org('trial').orgId);
  check('trial expiry charges the configured two-seat price',sub.status==='active'&&i.status==='paid'&&i.amount_paid===200);
  check('trial expiry real callback synchronizes invoice and active rights',local.invoices.some(x=>x.externalId===i.id&&x.amountPaid===200&&x.paymentStatus==='paid')&&local.subscriptions.some(x=>x.externalId===sub.id&&x.providerStatus==='active'));
  s.trialInvoiceId=i.id;save();return;
 }
 if(stage==='upgrade-pending'){
  const o=org('change');if(!o.declineId){o.declineId=(await stripe.paymentMethods.attach('pm_card_chargeCustomerFail',{customer:o.customerId})).id;save();}
  if(!s.upgrade){await stripe.subscriptions.update(o.subscriptionId,{default_payment_method:o.declineId});const p=await call('/admin/billing/changes/preview','POST',{key:'adv-upgrade-'+s.run,planCode:s.plans.pro.code,interval:'monthly',seats:3,timing:'now'},o.orgId);s.upgrade={operationId:p.id,previewMinor:p.result.amountDue};save();}
  const confirmed=await call('/admin/billing/changes/'+s.upgrade.operationId+'/confirm','POST',{},o.orgId);
  const sub=await stripe.subscriptions.retrieve(o.subscriptionId),c=await current(o.orgId);
  check('declined proration remains pending without premature upgrade',confirmed.result?.state==='PAYMENT_PENDING'&&!!sub.pending_update&&fixed(sub).price.id===s.plans.basic.priceId&&c.entitlement.seatsIncluded===2&&s.upgrade.previewMinor>0);
  s.upgrade.invoiceId=typeof sub.latest_invoice==='string'?sub.latest_invoice:sub.latest_invoice.id;save();return;
 }
 if(stage==='upgrade-pay'){
  await stripe.subscriptions.update(org('change').subscriptionId,{default_payment_method:org('change').visaId});let i=await stripe.invoices.retrieve(s.upgrade.invoiceId);if(i.status==='open')i=await stripe.invoices.pay(i.id,{payment_method:org('change').visaId});check('test card settles exactly the previewed proration',i.status==='paid'&&i.amount_paid===s.upgrade.previewMinor);return;
 }
 if(stage==='upgrade-verify'){
  const o=org('change'),sub=await stripe.subscriptions.retrieve(o.subscriptionId),c=await current(o.orgId),local=await snap(o.orgId);
  check('paid proration activates target tier and three seats',!sub.pending_update&&fixed(sub).price.id===s.plans.pro.priceId&&c.entitlement.seatsIncluded===3&&c.plan.code===s.plans.pro.code&&local.operations.some(x=>x.id===s.upgrade.operationId&&x.status==='SUCCEEDED'));return;
 }
 if(stage==='schedule'||stage==='schedule-again'){
  const key=stage==='schedule'?'scheduled':'scheduledAgain';if(!s[key]){const p=await call('/admin/billing/changes/preview','POST',{key:'adv-'+key+'-'+s.run,planCode:s.plans.basic.code,interval:'monthly',seats:2,timing:'period_end'},org('change').orgId);s[key]={operationId:p.id};save();}
  const op=await call('/admin/billing/changes/'+s[key].operationId+'/confirm','POST',{},org('change').orgId);s[key].scheduleId=op.result?.scheduleId;save();check(key+' preserves current seats until period end',op.result?.state==='SCHEDULED'&&(await current(org('change').orgId)).entitlement.seatsIncluded===3);return;
 }
 if(stage==='schedule-cancel'){const schedule=await stripe.subscriptionSchedules.retrieve(s.scheduled.scheduleId);if(schedule.status==='active'||schedule.status==='not_started')await stripe.subscriptionSchedules.release(schedule.id);return;}
 if(stage==='cancel-verify'){const local=await snap(org('change').orgId);check('cancelled schedule is reconciled without reducing seats',local.operations.some(x=>x.id===s.scheduled.operationId&&x.status==='CANCELED')&&(await current(org('change').orgId)).entitlement.seatsIncluded===3);return;}
 if(stage==='downgrade-advance'){await advance('change',org('change').periodEnd+7200);return;}
 if(stage==='downgrade-verify'){
  await clockReady(org('change').clockId);const i=await paidLatest(org('change').subscriptionId),c=await current(org('change').orgId),local=await snap(org('change').orgId);
  check('scheduled downgrade actually applies and bills two seats',i.status==='paid'&&i.amount_paid===200&&c.entitlement.seatsIncluded===2&&c.plan.code===s.plans.basic.code&&local.operations.some(x=>x.id===s.scheduledAgain.operationId&&x.status==='SUCCEEDED'));s.downgradeInvoiceId=i.id;save();return;
 }
 if(stage==='coupon-race'){
  if(!s.couponRace){const outcomes=await Promise.allSettled(['couponA','couponB'].map(key=>stripe.subscriptions.create({customer:org(key).customerId,items:[{price:s.plans.coupon.priceId}],discounts:[{promotion_code:s.coupon.promotionId}],metadata:{organizationId:org(key).orgId,application:'billing-platform'}},{idempotencyKey:'adv:'+s.run+':coupon:'+key})));
   s.couponRace=outcomes.map((r,i)=>({key:['couponA','couponB'][i],...(r.status==='fulfilled'?{subscriptionId:r.value.id}:{errorType:r.reason.type,errorCode:r.reason.code??null})}));save();}
  const success=s.couponRace.filter(x=>x.subscriptionId),denied=s.couponRace.filter(x=>x.errorType==='StripeInvalidRequestError');
  const promotion=await stripe.promotionCodes.retrieve(s.coupon.promotionId);
  check('concurrent real redemption cap permits only one subscription',success.length===1&&denied.length===1&&promotion.times_redeemed===1);
  const win=success[0],i=await paidLatest(win.subscriptionId);check('real first invoice receives 25 percent discount',i.status==='paid'&&i.amount_paid===75&&i.subtotal===100);
  const upcoming=await stripe.invoices.createPreview({customer:org(win.key).customerId,subscription:win.subscriptionId});check('once-only coupon does not discount the next invoice',upcoming.amount_due===100);
  s.couponInvoiceId=i.id;save();return;
 }
 if(stage==='coupon-verify'){
  const win=s.couponRace.find(x=>x.subscriptionId),local=await snap(org(win.key).orgId),owner=await snap(org('couponA').orgId),loser=s.couponRace.find(x=>!x.subscriptionId);
  check('real discounted payment is synchronized and losing customer has no paid rights',local.invoices.some(x=>x.externalId===s.couponInvoiceId&&x.amountPaid===75)&&!((await snap(org(loser.key).orgId)).subscriptions.some(x=>['stripe','paypal','stripe_fixed_term'].includes(x.provider)&&x.status==='ACTIVE')));
  check('promotion redemption count is synchronized locally',owner.coupons.some(x=>x.externalId===s.coupon.promotionId&&x.timesRedeemed===1));return;
 }
 if(stage==='coupon-expiry'){
  if(Date.now()<=Date.parse(s.expiryCoupon.expiresAt))throw Error('WAIT_REAL_EXPIRY');
  let rejected=false;try{await stripe.subscriptions.create({customer:org('couponExpiry').customerId,items:[{price:s.plans.coupon.priceId}],discounts:[{promotion_code:s.expiryCoupon.promotionId}]},{idempotencyKey:'adv:'+s.run+':expired'});}catch(e){rejected=e.type==='StripeInvalidRequestError'&&/expired|inactive|no longer/i.test(e.message);}
  check('expired real promotion cannot create a paid subscription',rejected&&(await stripe.subscriptions.list({customer:org('couponExpiry').customerId,status:'all'})).data.length===0);return;
 }
 if(stage==='canary'){
  const o=org('backup');if(!o.workspaceId){o.workspaceId=(await call('/workspaces','POST',{name:'Restore evidence'},o.orgId)).id;save();}if(!o.projectId){o.projectId=(await call('/projects','POST',{name:'Restore evidence',workspaceId:o.workspaceId},o.orgId)).id;save();}
  const content=Buffer.from('Billing restore acceptance '+s.run+'\n');
  if(!o.fileId){const form=new FormData();form.set('projectId',o.projectId);form.set('file',new Blob([content],{type:'text/plain'}),'restore-canary.txt');o.fileId=(await call('/files/upload','POST',form,o.orgId)).id;save();}
  const bytes=await call('/files/'+o.fileId+'/download','GET',null,o.orgId,true),row=await db.withOrg(o.orgId,tx=>tx.file.findFirstOrThrow({where:{id:o.fileId,organizationId:o.orgId}}));
  o.objectKey=row.objectKey;o.sha256=crypto.createHash('sha256').update(content).digest('hex');o.size=content.length;save();check('backup canary is uploaded and downloaded through authorized API',crypto.createHash('sha256').update(bytes).digest('hex')===o.sha256);return;
 }
 if(stage==='report'){
  const required=[
   'trialing grants configured seats before payment','trial expiry charges the configured two-seat price','trial expiry real callback synchronizes invoice and active rights',
   'declined proration remains pending without premature upgrade','test card settles exactly the previewed proration','paid proration activates target tier and three seats',
   'scheduled preserves current seats until period end','cancelled schedule is reconciled without reducing seats','scheduledAgain preserves current seats until period end','scheduled downgrade actually applies and bills two seats',
   'concurrent real redemption cap permits only one subscription','real first invoice receives 25 percent discount','once-only coupon does not discount the next invoice',
   'real discounted payment is synchronized and losing customer has no paid rights','promotion redemption count is synchronized locally','expired real promotion cannot create a paid subscription',
   'backup canary is uploaded and downloaded through authorized API'];
  const missing=required.filter(name=>!s.checks.some(c=>c.name===name&&c.pass));
  const result={status:missing.length?'incomplete':'passed',missing,basis:'real Stripe Test API, deployed platform endpoints and provider-driven projections; independent Test Clocks, no Live funds',verifiedAt:new Date().toISOString(),checks:s.checks,trialInvoiceId:s.trialInvoiceId,prorationInvoiceId:s.upgrade?.invoiceId,previewMinor:s.upgrade?.previewMinor,downgradeInvoiceId:s.downgradeInvoiceId,couponInvoiceId:s.couponInvoiceId,promotionId:s.coupon.promotionId,organizations:Object.values(s.orgs).map(o=>o.orgId)};
  fs.writeFileSync('/config/advanced-sandbox-acceptance.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));return;
 }
 throw Error('Unknown stage');
 }finally{await db.$disconnect();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
