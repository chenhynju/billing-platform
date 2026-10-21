/* Read-only provider/state checks. Login writes its ordinary audit; no charges or reconciliation. */
const fs=require('node:fs'),crypto=require('node:crypto'),Stripe=require('stripe');
async function main(){
 if(!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'')||process.env.PAYPAL_ENV==='live'||process.env.ALLOW_LIVE_BILLING==='true')throw Error('Sandbox only');
 const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:15000,maxNetworkRetries:1});
 const access=require('dotenv').parse(fs.readFileSync('/config/sandbox-access.env'));
 const state=JSON.parse(fs.readFileSync('/config/advanced-sandbox-state.json'));
 const links=JSON.parse(fs.readFileSync('/config/checkout-links.json'));
 const term=JSON.parse(fs.readFileSync('/config/fixed-term-checkout.json'));
 const checks=[];let token;
 const check=(name,pass)=>{checks.push({name,pass:!!pass});console.log((pass?'PASS ':'FAIL ')+name);};
 async function call(route,org,options={}){return fetch('https://billing-api.purelamp.uk/api/v1'+route,{...options,headers:{...(token?{authorization:'Bearer '+token}:{}),...(org?{'x-organization-id':org}:{}),...options.headers},signal:AbortSignal.timeout(20000)});}
 async function get(route,org){const r=await call(route,org);if(!r.ok)throw Error(route+' '+r.status);return r.json();}
 check('public API ready',(await get('/health/ready')).status==='ok');
 check('anonymous admin access denied',(await call('/admin/billing/snapshot',state.orgs.trial.orgId)).status===401);
 const login=await call('/auth/login',null,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:access.SANDBOX_ADMIN_EMAIL,password:access.SANDBOX_ADMIN_PASSWORD})});if(!login.ok)throw Error('Login failed');token=(await login.json()).accessToken;
 check('verified admin login succeeds',!!token);
 check('foreign organization context denied',[403,404].includes((await call('/admin/billing/snapshot','selftest-foreign-denied')).status));
 const snaps={};for(const [key,o] of Object.entries(state.orgs))snaps[key]=await get('/admin/billing/snapshot',o.orgId);
 check('snapshots remain tenant scoped',Object.entries(snaps).every(([key,s])=>['subscriptions','invoices','operations','coupons','events'].every(k=>s[k].every(row=>row.organizationId===state.orgs[key].orgId))));
 check('Stripe remains configured for Test',snaps.trial.configuration.enabled&&snaps.trial.configuration.mode==='test');
 const ppConfig=await get('/admin/billing/paypal/configuration',state.orgs.trial.orgId);
 check('PayPal remains configured for Sandbox',ppConfig.enabled&&ppConfig.mode==='sandbox');
 for(const [key,id,seats,plan] of [['trial',state.trialInvoiceId,2,state.plans.basic.code],['change',state.downgradeInvoiceId,2,state.plans.basic.code]]){
  const provider=await stripe.subscriptions.retrieve(state.orgs[key].subscriptionId),invoice=await stripe.invoices.retrieve(id),local=await get('/organizations/current',state.orgs[key].orgId);
  check(key+' paid invoice matches current provider state',provider.status==='active'&&invoice.status==='paid'&&invoice.amount_paid===200&&snaps[key].invoices.some(i=>i.externalId===id&&i.amountPaid===200&&i.paymentStatus==='paid'));
  check(key+' current tier and seats remain correct',local.entitlement.seatsIncluded===seats&&local.plan.code===plan);
 }
 check('scheduled change remains finalized',snaps.change.operations.some(o=>o.id===state.scheduledAgain.operationId&&o.status==='SUCCEEDED')&&snaps.change.operations.some(o=>o.id===state.scheduled.operationId&&o.status==='CANCELED'));
 const discounted=await stripe.invoices.retrieve(state.couponInvoiceId),promotion=await stripe.promotionCodes.retrieve(state.coupon.promotionId);
 check('discounted invoice and redemption count remain correct',discounted.status==='paid'&&discounted.amount_paid===75&&promotion.times_redeemed===1&&snaps.couponA.coupons.some(c=>c.externalId===promotion.id&&c.timesRedeemed===1));
 const termSession=await stripe.checkout.sessions.retrieve(term.sessionId),termLocal=await get('/admin/billing/snapshot',term.orgId);
 check('fixed term remains a paid one-off without channel subscription',termSession.mode==='payment'&&termSession.payment_status==='paid'&&!termSession.subscription&&termLocal.subscriptions.some(s=>s.provider==='stripe_fixed_term'&&s.status==='ACTIVE'&&s.seats===3));
 const sample=state.orgs.backup;const downloaded=await call('/files/'+sample.fileId+'/download',sample.orgId);
 check('authorized upload still downloads with original hash',downloaded.ok&&crypto.createHash('sha256').update(Buffer.from(await downloaded.arrayBuffer())).digest('hex')===sample.sha256);
 check('foreign upload download is denied',[403,404].includes((await call('/files/'+sample.fileId+'/download',state.orgs.trial.orgId)).status));
 const recoveries={};for(const key of ['trial','change','couponA','couponB','couponExpiry']){const r=await get('/admin/billing/recovery',state.orgs[key].orgId);recoveries[key]={openAlerts:r.openAlerts,unresolved:r.operations.filter(o=>['WEBHOOK','RECONCILE'].includes(o.kind)&&['UNKNOWN','FAILED'].includes(o.status)).length};}
 check('advanced acceptance tenants have no unresolved recovery alerts',Object.values(recoveries).every(r=>r.openAlerts===0&&r.unresolved===0));
 const auth=await fetch('https://api-m.sandbox.paypal.com/v1/oauth2/token',{method:'POST',headers:{authorization:'Basic '+Buffer.from(process.env.PAYPAL_CLIENT_ID+':'+process.env.PAYPAL_CLIENT_SECRET).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:'grant_type=client_credentials',signal:AbortSignal.timeout(15000)});if(!auth.ok)throw Error('PayPal OAuth '+auth.status);
 const ppToken=(await auth.json()).access_token;
 const ppResponse=await fetch('https://api-m.sandbox.paypal.com/v1/billing/subscriptions/'+encodeURIComponent(links.paypal.subscriptionId),{headers:{authorization:'Bearer '+ppToken},signal:AbortSignal.timeout(15000)});if(!ppResponse.ok)throw Error('PayPal subscription '+ppResponse.status);const pp=await ppResponse.json(),ppLocal=await get('/admin/billing/snapshot',links.paypalOrgId);
 const paypalState={id:pp.id,status:pp.status,lastPayment:pp.billing_info?.last_payment?.amount??null,local:ppLocal.subscriptions.filter(s=>s.provider==='paypal').map(s=>({externalId:s.externalId,status:s.status,providerStatus:s.providerStatus}))};
 console.log(JSON.stringify({paypalState}));
 check('PayPal paid subscription remains active and locally synchronized',pp.status==='ACTIVE'&&Number(pp.billing_info?.last_payment?.amount?.value)===29&&ppLocal.subscriptions.some(s=>s.provider==='paypal'&&s.externalId===pp.id&&s.status==='ACTIVE'));
 for(const [provider,body] of [['stripe','{}'],['paypal','{}']]){const r=await call('/billing/'+provider+'/webhook',null,{method:'POST',headers:{'content-type':'application/json'},body});check(provider+' webhook rejects unsigned events',[400,401].includes(r.status));}
 const result={status:checks.every(c=>c.pass)?'passed':'failed',verifiedAt:new Date().toISOString(),basis:'fresh deployed public HTTP and read-only Stripe Test/PayPal Sandbox lookups; no new payments, no manual reconciliation',checks,recoveries,paypalState,liveEnabled:false};
 fs.writeFileSync('/config/selftest-online-20261021.json',JSON.stringify(result,null,2),{mode:0o600});if(result.status!=='passed')process.exitCode=1;
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
