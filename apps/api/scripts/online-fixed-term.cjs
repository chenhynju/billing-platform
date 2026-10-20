/* Real Test checkout creation only. A human completes hosted payment separately. */
const fs=require('node:fs');
const Stripe=require('stripe');
async function main(){
 if(!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY??'')||process.env.ALLOW_LIVE_BILLING==='true')throw Error('Stripe Test only');
 const base=process.env.BILLING_ACCEPTANCE_API||'https://billing-api.purelamp.uk/api/v1';
 const access=process.env.BILLING_ACCESS_FILE?require('dotenv').parse(fs.readFileSync(process.env.BILLING_ACCESS_FILE)):{};
 let token;
 async function call(route,method='GET',body,org){const r=await fetch(base+route,{method,headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...(org?{'x-organization-id':org}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});const data=await r.json();if(!r.ok)throw Error(route+' HTTP '+r.status+' '+JSON.stringify(data));return data;}
 token=(await call('/auth/login','POST',{email:access.SANDBOX_ADMIN_EMAIL??process.env.SANDBOX_ADMIN_EMAIL,password:access.SANDBOX_ADMIN_PASSWORD??process.env.SANDBOX_ADMIN_PASSWORD})).accessToken;
 const me=await call('/users/me');if(!me.isPlatformAdmin)throw Error('Platform administrator required');
 const name='Billing Fixed Term Sandbox';
 const org=me.organizations.find(o=>o.name===name)??await call('/organizations','POST',{name});
 const snapshot=await call('/admin/billing/snapshot','GET',null,org.id);if(snapshot.configuration.mode!=='test')throw Error('API is not Test');
 const catalog=await call('/admin/billing/plans','GET',null,org.id),code='SANDBOX_TERM_30D';
 let plan=catalog.find(p=>p.code===code);
 const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:15000,maxNetworkRetries:1});
 if(!plan){
  const product=await stripe.products.create({name:'Billing Platform 30天席位包 · Test',metadata:{application:'billing-platform',environment:'sandbox'}},{idempotencyKey:'billing-platform:term30:product:v1'});
  const price=await stripe.prices.create({product:product.id,currency:'usd',unit_amount:100,metadata:{application:'billing-platform',code}},{idempotencyKey:'billing-platform:term30:price:v1'});
  plan=await call('/admin/billing/plans','POST',{code,name:'沙箱30天席位包（不续费）',purchaseMode:'FIXED_TERM',termDays:30,termMinor:100,stripeTermPriceId:price.id,monthlyMinor:0,yearlyMinor:0,currency:'usd',seatBased:true,trialDays:0,pricingMode:'FIXED',meters:[],seatsIncluded:3,aiCredits:10000,maxProjects:10,storageGb:3,features:{audit:true},benefits:{},usageUnitAmount:0},org.id);
 }
 if(plan.publication==='DRAFT')await call('/admin/billing/plans/'+plan.id+'/publish','POST',{},org.id);
 const request={planCode:code,interval:'fixed_term',seats:3};
 const checkout=await call('/admin/billing/checkout','POST',request,org.id),again=await call('/admin/billing/checkout','POST',request,org.id);
 const session=await stripe.checkout.sessions.retrieve(checkout.sessionId),price=await stripe.prices.retrieve(plan.stripeTermPriceId);
 const after=await call('/admin/billing/snapshot','GET',null,org.id);
 const checks=[{name:'real one-time Stripe Price validated and published',pass:price.active&&!price.recurring&&price.unit_amount===100},{name:'real hosted checkout is payment mode without a subscription',pass:session.mode==='payment'&&!session.subscription&&session.amount_total===300},{name:'checkout replay reuses the same provider session',pass:again.sessionId===checkout.sessionId},{name:'unpaid checkout has not granted fixed-term seats',pass:session.payment_status==='unpaid'&&!after.subscriptions.some(s=>s.provider==='stripe_fixed_term'&&s.status==='ACTIVE')}];
 if(checks.some(c=>!c.pass))throw Error('Checkout verification failed');
 const result={status:'pending-human-payment',basis:'real Stripe Test API and deployed public HTTP, creation verified; payment and webhook fulfillment not yet tested',orgId:org.id,planCode:code,termDays:30,purchasedSeats:3,amountMinor:300,currency:'usd',sessionId:session.id,checks};
 const directory=process.env.BILLING_EVIDENCE_DIR||'/config';
 fs.writeFileSync(directory+'/fixed-term-checkout.json',JSON.stringify({...result,url:checkout.url},null,2),{mode:0o600});
 fs.writeFileSync(directory+'/fixed-term-online-acceptance.json',JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
