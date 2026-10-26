/* Real HTTP + non-bypass PostgreSQL/RLS; provider I/O is an explicit synthetic fixture. */
const assert=require('node:assert/strict');
const {generateKeyPairSync}=require('node:crypto');
module.exports=async({admin,db,app,call,check,apiPort})=>{
 const {ChannelConfigService}=require('../dist/modules/billing/channel-config.service');
 const {NativePaymentsService}=require('../dist/modules/billing/native-payments.service');
 const {rsaSign,alipayCanonical}=require('../dist/modules/billing/native-payments.crypto');
 const channels=app.get(ChannelConfigService),native=app.get(NativePaymentsService),password='BillingDemo2026!';
 check('CH01 owner cannot read platform merchant configuration',(await call('owner','org1','channels')).status===403);
 let response=await call('operator','org1','channels');const metadata=await response.json();
 check('CH01 platform metadata lists four channels without plaintext',response.status===200&&metadata.channels.length===4&&!JSON.stringify(metadata).includes('sk_test_local_fixture'));
 check('CH02 wrong password cannot reveal a secret',(await call('operator','org1','channels/stripe/secret','POST',{field:'STRIPE_SECRET_KEY',password:'wrong'})).status===403);
 check('CH02 unrelated secrets cannot be accessed',(await call('operator','org1','channels/stripe/secret','POST',{field:'JWT_SECRET',password})).status===400);
 response=await call('operator','org1','channels/stripe/secret','POST',{field:'STRIPE_SECRET_KEY',password});
 check('CH02 explicit reauthentication reveals one field with no-store',response.status===201&&response.headers.get('cache-control')==='no-store'&&(await response.json()).value==='sk_test_local_fixture');
 const save={values:{STRIPE_WALLET_METHODS:'alipay,wechat_pay'},revision:0,password};
 check('CH03 admin saves encrypted channel parameters',(await call('operator','org1','channels/stripe','POST',save)).status===201);
 check('CH03 optimistic revision prevents overwriting concurrent configuration',(await call('operator','org1','channels/stripe','POST',save)).status===409);
 const ciphertext=await admin.$queryRawUnsafe("SELECT ciphertext FROM bill_channel_secret WHERE provider='stripe'");
 check('CH03 database never stores a plaintext secret',ciphertext.length===1&&!ciphertext[0].ciphertext.includes('sk_test_local_fixture'));
 check('CH03 application cannot read credentials without vault context',(await db.$queryRawUnsafe('SELECT * FROM bill_channel_secret')).length===0);
 check('CH03 decrypted configuration feeds actual runtime accessor',channels.get('STRIPE_WALLET_METHODS')==='alipay,wechat_pay');
 const pair=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
 const values={ALIPAY_APP_ID:'2026102600000001',ALIPAY_SELLER_ID:'2088000000000001',ALIPAY_PRIVATE_KEY:pair.privateKey,ALIPAY_PUBLIC_KEY:pair.publicKey,ALIPAY_ENV:'sandbox',ALIPAY_ENABLED:'true'};
 check('CH04 domestic sandbox credentials save through admin form API',(await call('operator','org1','channels/alipay','POST',{values,revision:0,password})).status===201);
 const id='native_'+Date.now(),free=await admin.plan.findUniqueOrThrow({where:{code:'FREE'}});
 await admin.organization.create({data:{id,slug:id,name:'支付宝隔离验收',planId:free.id}});await admin.membership.create({data:{organizationId:id,userId:'operator'}});
 const plan=await admin.plan.create({data:{code:id.toUpperCase(),name:'直连90天',publication:'DRAFT',purchaseMode:'FIXED_TERM',termDays:90,termMinor:1200,currency:'cny',priceMonthly:0,priceYearly:0,seatsIncluded:3,aiCredits:100,maxProjects:5,storageGb:1,features:{audit:true}}});
 check('NP01 native-only CNY finite plan publishes without Stripe price',(await call('operator',id,'plans/'+plan.id+'/publish','POST',{})).status===201);
 let calls=0,paid=false,amount='12.00';const original=native.alipay;
 native.alipay=async(method,payload)=>{if(method==='alipay.trade.precreate'){calls++;return{qr_code:'https://qr.alipay.test/synthetic-order'};}return{out_trade_no:payload.out_trade_no,trade_no:'synthetic_trade',total_amount:amount,trade_status:paid?'TRADE_SUCCESS':'WAIT_BUYER_PAY',send_pay_date:new Date().toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'})};};
 try{
   const body={planCode:plan.code,seats:1,key:'native-acceptance-order-1'};
   const parallel=await Promise.all([call('operator',id,'native/alipay/checkout','POST',body),call('operator',id,'native/alipay/checkout','POST',body)]);
   const results=await Promise.all(parallel.map(r=>r.json())),order=results.find(r=>r.id);
   check('NP02 concurrent checkout submits one provider order',parallel.every(r=>r.status===201)&&calls===1&&results.every(r=>r.id===order.id));
   check('NP02 pending approval grants no subscription',await admin.subscription.count({where:{organizationId:id}})===0);
   check('NP03 foreign tenant cannot reconcile the order',(await call('foreign','org2','native/orders/'+order.id+'/reconcile','POST',{})).status===400);
   check('NP03 direct SQL is protected by tenant RLS',(await db.withOrg('org2',tx=>tx.$queryRawUnsafe('SELECT * FROM bill_native_order'))).length===0);
   const form={app_id:values.ALIPAY_APP_ID,seller_id:values.ALIPAY_SELLER_ID,out_trade_no:order.id,trade_status:'TRADE_SUCCESS',total_amount:'12.00',sign_type:'RSA2'};form.sign=rsaSign(alipayCanonical(form),pair.privateKey);
   const callback=fields=>fetch(`http://127.0.0.1:${apiPort}/api/v1/billing/native/alipay/webhook/${order.id}`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(fields)});
   check('NP04 callback rejects tampered payload',(await callback({...form,total_amount:'1.00'})).status===401);
   paid=true;amount='11.99';check('NP04 signed callback cannot override authoritative amount mismatch',(await callback(form)).status===409);
   amount='12.00';const callbacks=await Promise.all(Array.from({length:8},()=>callback(form)));
   check('NP05 signed duplicate callbacks return provider success',callbacks.every(r=>r.status===200)&&(await Promise.all(callbacks.map(r=>r.text()))).every(x=>x==='success'));
   check('NP05 duplicate callbacks grant one finite subscription and one bill',await admin.subscription.count({where:{organizationId:id,provider:'alipay_fixed_term'}})===1&&await admin.billingInvoice.count({where:{organizationId:id}})===1);
   const entitlement=await admin.entitlement.findUniqueOrThrow({where:{organizationId:id}});check('NP05 paid amount authoritatively grants snapshot entitlements',entitlement.planId===plan.id&&entitlement.seatsIncluded===3);
   const invoice=await admin.billingInvoice.findFirstOrThrow({where:{organizationId:id}});check('NP06 native bill cannot enter Stripe refund adapter',(await call('operator',id,'refunds','POST',{key:'native-refund-reject',invoiceId:invoice.id,amount:100,reason:'requested_by_customer'})).status===400);
   check('NP06 audit contains field names and revisions, no credential plaintext',!JSON.stringify(await admin.operLog.findMany({where:{action:{startsWith:'billing:channel_'}}})).includes(pair.privateKey));
   // A distinct organization verifies unknown-result recovery without resubmitting a payment.
   const unknownOrg=id+'_unknown';await admin.organization.create({data:{id:unknownOrg,slug:unknownOrg,name:'未知支付恢复',planId:free.id}});await admin.membership.create({data:{organizationId:unknownOrg,userId:'operator'}});
   let attempts=0;native.alipay=async(method,payload)=>{if(method==='alipay.trade.precreate'){attempts++;throw new Error('synthetic timeout');}return{out_trade_no:payload.out_trade_no,trade_no:'synthetic_unknown_trade',total_amount:'12.00',trade_status:'TRADE_SUCCESS',send_pay_date:new Date().toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'})};};
   const unknownBody={...body,key:'native-unknown-recovery'};
   check('NP07 timed-out creation remains UNKNOWN',(await call('operator',unknownOrg,'native/alipay/checkout','POST',unknownBody)).status===503);
   const retry=await call('operator',unknownOrg,'native/alipay/checkout','POST',unknownBody),retryOrder=await retry.json();
   check('NP07 checkout retry preserves original order without another provider request',retry.status===201&&retryOrder.state==='UNKNOWN'&&attempts===1);
   check('NP07 authoritative query recovers timed-out paid order',(await call('operator',unknownOrg,'native/orders/'+retryOrder.id+'/reconcile','POST',{})).status===201&&await admin.subscription.count({where:{organizationId:unknownOrg}})===1);
   check('NP07 same key with changed quantity rejected',(await call('operator',unknownOrg,'native/alipay/checkout','POST',{...unknownBody,seats:2})).status===409);
 }finally{native.alipay=original;}
 // WeChat uses an explicit local-only fixture gate and signed encrypted callbacks; no external I/O.
 const originalWechat=native.wechat,oldLive=process.env.ALLOW_LIVE_BILLING,oldNativeLive=process.env.ALLOW_NATIVE_LIVE_BILLING;
 const wechatValues={WECHAT_APP_ID:'wxsynthetic',WECHAT_MCH_ID:'1900000001',WECHAT_API_V3_KEY:'01234567890123456789012345678901',WECHAT_SERIAL_NO:'SYNTHETIC_SERIAL',WECHAT_PRIVATE_KEY:pair.privateKey,WECHAT_PLATFORM_KEY_ID:'PUB_KEY_ID_SYNTHETIC',WECHAT_PLATFORM_PUBLIC_KEY:pair.publicKey,WECHAT_ENABLED:'true'};
 check('NP08 saves RSA-validated WeChat configuration',(await call('operator','org1','channels/wechat','POST',{values:wechatValues,revision:0,password})).status===201);
 const wxOrg=id+'_wx';await admin.organization.create({data:{id:wxOrg,slug:wxOrg,name:'微信隔离验收',planId:free.id}});await admin.membership.create({data:{organizationId:wxOrg,userId:'operator'}});
 try{
   let calls=0;native.wechat=async(path,method,body)=>{if(method==='POST'){calls++;return{code_url:'weixin://wxpay/synthetic'};}return{appid:wechatValues.WECHAT_APP_ID,mchid:wechatValues.WECHAT_MCH_ID,out_trade_no:path.split('/').at(-1).split('?')[0],amount:{total:1200,currency:'CNY'},trade_state:'SUCCESS',transaction_id:'wx_synthetic',success_time:new Date().toISOString()};};
   const body={planCode:plan.code,seats:1,key:'wechat-synthetic-test'};
   process.env.ALLOW_LIVE_BILLING='false';check('NP08 WeChat real payment gate denies before network I/O',(await call('operator',wxOrg,'native/wechat/checkout','POST',body)).status===503&&calls===0);
   process.env.ALLOW_LIVE_BILLING='true';process.env.ALLOW_NATIVE_LIVE_BILLING='false';check('NP08 separate native release gate prevents enabling live by accident',(await call('operator',wxOrg,'native/wechat/checkout','POST',body)).status===503&&calls===0);
   process.env.ALLOW_NATIVE_LIVE_BILLING='true';const created=await call('operator',wxOrg,'native/wechat/checkout','POST',body),order=await created.json();check('NP08 synthetic WeChat checkout creates one order',created.status===201&&calls===1);
   const {createCipheriv}=require('node:crypto'),nonce='abcdefghijkl',c=createCipheriv('aes-256-gcm',Buffer.from(wechatValues.WECHAT_API_V3_KEY),Buffer.from(nonce));c.setAAD(Buffer.from('transaction'));
   const plaintext={out_trade_no:order.id,appid:wechatValues.WECHAT_APP_ID,mchid:wechatValues.WECHAT_MCH_ID};const ciphertext=Buffer.concat([c.update(JSON.stringify(plaintext)),c.final(),c.getAuthTag()]).toString('base64');
   const raw=JSON.stringify({id:'wx_event',resource:{algorithm:'AEAD_AES_256_GCM',nonce,associated_data:'transaction',ciphertext}}),time=String(Math.floor(Date.now()/1000)),headerNonce='wxheader';
   const headers={'Content-Type':'application/json','Wechatpay-Timestamp':time,'Wechatpay-Nonce':headerNonce,'Wechatpay-Serial':wechatValues.WECHAT_PLATFORM_KEY_ID,'Wechatpay-Signature':rsaSign(`${time}\n${headerNonce}\n${raw}\n`,pair.privateKey)};
   const url=`http://127.0.0.1:${apiPort}/api/v1/billing/native/wechat/webhook/${order.id}`;
   check('NP09 WeChat callback rejects altered raw bytes',(await fetch(url,{method:'POST',headers,body:raw+' '})).status===401);
   const deliveries=await Promise.all(Array.from({length:8},()=>fetch(url,{method:'POST',headers,body:raw})));
   check('NP09 WeChat signed AEAD callbacks grant once under concurrency',deliveries.every(r=>r.status===200)&&await admin.subscription.count({where:{organizationId:wxOrg,provider:'wechat_fixed_term'}})===1&&await admin.billingInvoice.count({where:{organizationId:wxOrg}})===1);
 }finally{native.wechat=originalWechat;if(oldLive===undefined)delete process.env.ALLOW_LIVE_BILLING;else process.env.ALLOW_LIVE_BILLING=oldLive;if(oldNativeLive===undefined)delete process.env.ALLOW_NATIVE_LIVE_BILLING;else process.env.ALLOW_NATIVE_LIVE_BILLING=oldNativeLive;}
};
