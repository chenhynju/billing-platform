/* Read-only verification after a human completes the hosted Stripe Test payment. */
const fs=require('node:fs'),Stripe=require('stripe');
async function main(){
 if(!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY??''))throw Error('Stripe Test only');
 const source=JSON.parse(fs.readFileSync(process.env.BILLING_LINK_FILE||'/config/fixed-term-checkout.json'));
 const access=process.env.BILLING_ACCESS_FILE?require('dotenv').parse(fs.readFileSync(process.env.BILLING_ACCESS_FILE)):process.env;
 const base=process.env.BILLING_ACCEPTANCE_API||'https://billing-api.purelamp.uk/api/v1';let token;
 async function call(route,body,org){const r=await fetch(base+route,{method:body?'POST':'GET',headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...(org?{'x-organization-id':org}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error(route+' HTTP '+r.status);return r.json();}
 const health=await call('/health/ready');
 token=(await call('/auth/login',{email:access.SANDBOX_ADMIN_EMAIL,password:access.SANDBOX_ADMIN_PASSWORD})).accessToken;
 const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:15000}),session=await stripe.checkout.sessions.retrieve(source.sessionId);
 const snapshot=await call('/admin/billing/snapshot',null,source.orgId),current=await call('/organizations/current',null,source.orgId);
 const invoice=session.invoice?await stripe.invoices.retrieve(typeof session.invoice==='string'?session.invoice:session.invoice.id):null;
 const sub=snapshot.subscriptions.find(s=>s.externalId===session.id),paid=invoice?.status_transitions?.paid_at;
 const checks=[{name:'public backend database and Redis ready',pass:health.status==='ok'},{name:'Stripe Test one-time checkout paid, no recurring subscription',pass:session.mode==='payment'&&session.status==='complete'&&session.payment_status==='paid'&&!session.subscription},{name:'paid invoice matches one-time amount',pass:invoice?.status==='paid'&&invoice.amount_paid===source.amountMinor&&invoice.currency===source.currency},{name:'real webhook granted finite purchased seats',pass:sub?.provider==='stripe_fixed_term'&&sub.status==='ACTIVE'&&sub.seats===source.purchasedSeats&&current.entitlement?.seatsIncluded===source.purchasedSeats&&current.plan?.code===source.planCode},{name:'validity matches trusted paid timestamp, no automatic renewal',pass:!!paid&&!!sub&&new Date(sub.currentPeriodStart).getTime()===paid*1000&&new Date(sub.currentPeriodEnd).getTime()===(paid+source.termDays*86400)*1000&&sub.cancelAtPeriodEnd===true},{name:'real public checkout webhook processed',pass:snapshot.events.some(e=>e.type==='checkout.session.completed'&&e.processed)},{name:'paid invoice projected locally',pass:snapshot.invoices.some(i=>i.externalId===invoice?.id&&i.amountPaid===source.amountMinor&&i.paymentStatus==='paid')}];
 const result={status:checks.every(c=>c.pass)?'passed':session.payment_status==='unpaid'?'pending-human-payment':'pending-webhook-or-review',basis:'real Stripe Test state and deployed API, without manual reconciliation',verifiedAt:new Date().toISOString(),orgId:source.orgId,sessionId:session.id,planCode:source.planCode,mode:session.mode,paymentStatus:session.payment_status,channelSubscription:session.subscription,invoiceId:invoice?.id??null,paidMinor:invoice?.amount_paid??null,currency:invoice?.currency??source.currency,purchasedSeats:sub?.seats??null,validFrom:sub?.currentPeriodStart??null,validUntil:sub?.currentPeriodEnd??null,checks};
 fs.writeFileSync((process.env.BILLING_EVIDENCE_DIR||'/config')+'/fixed-term-payment-acceptance.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result));
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
