const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,generateKeyPairSync,createCipheriv}=require('node:crypto');
const {sealChannel,openChannel}=require('../dist/modules/billing/channel-crypto');
const {rsaSign,rsaVerify,alipayCanonical,verifyWechat,decryptWechat}=require('../dist/modules/billing/native-payments.crypto');
const {decimalMinor,extractJsonObject}=require('../dist/modules/billing/native-payments.service');
const {ChannelConfigService}=require('../dist/modules/billing/channel-config.service');
const pair=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
test('credential envelopes are randomized, authenticated and bound to channel revision',()=>{
 const key=randomBytes(32),value={STRIPE_SECRET_KEY:'sk_test_private_example'};
 const a=sealChannel(value,key,'stripe:1'),b=sealChannel(value,key,'stripe:1');
 assert.notEqual(a,b);assert.ok(!a.includes(value.STRIPE_SECRET_KEY));assert.deepEqual(openChannel(a,key,'stripe:1'),value);
 for(const [k,c]of [[randomBytes(32),'stripe:1'],[key,'paypal:1'],[key,'stripe:2']])assert.throws(()=>openChannel(a,k,c));
 assert.throws(()=>openChannel(a.slice(0,-6)+'AAAAAA',key,'stripe:1'));
});
test('WeChat signatures reject altered payloads, untrusted key IDs and stale notifications',()=>{
 const body='{"id":"event"}',time=String(Math.floor(Date.now()/1000)),nonce='abcdef';
 const headers={'wechatpay-timestamp':time,'wechatpay-nonce':nonce,'wechatpay-serial':'PUB_KEY_ID_TEST','wechatpay-signature':rsaSign(`${time}\n${nonce}\n${body}\n`,pair.privateKey)};
 const v={WECHAT_PLATFORM_KEY_ID:'PUB_KEY_ID_TEST',WECHAT_PLATFORM_PUBLIC_KEY:pair.publicKey};
 assert.doesNotThrow(()=>verifyWechat(body,headers,v));assert.throws(()=>verifyWechat(body+' ',headers,v));assert.throws(()=>verifyWechat(body,{...headers,'wechatpay-serial':'ATTACKER'},v));assert.throws(()=>verifyWechat(body,{...headers,'wechatpay-timestamp':'1'},v));
});
test('WeChat AEAD resource authentication rejects ciphertext or associated-data tampering',()=>{
 const key='01234567890123456789012345678901',nonce='012345678901',aad='transaction',plain={out_trade_no:'order',amount:{total:1200}};
 const c=createCipheriv('aes-256-gcm',Buffer.from(key),Buffer.from(nonce));c.setAAD(Buffer.from(aad));const ciphertext=Buffer.concat([c.update(JSON.stringify(plain)),c.final(),c.getAuthTag()]).toString('base64');
 const r={algorithm:'AEAD_AES_256_GCM',nonce,associated_data:aad,ciphertext};assert.deepEqual(decryptWechat(r,key),plain);assert.throws(()=>decryptWechat({...r,associated_data:'wrong'},key));assert.throws(()=>decryptWechat({...r,algorithm:'AES-CBC'},key));
});
test('Alipay callback canonicalization excludes signature fields and preserves decoded values',()=>{
 const fields={out_trade_no:'order',app_id:'app',subject:'中文 & text',empty:'',sign_type:'RSA2',sign:'excluded'};
 const canonical=alipayCanonical(fields);assert.equal(canonical,'app_id=app&out_trade_no=order&subject=中文 & text');assert.ok(rsaVerify(canonical,rsaSign(canonical,pair.privateKey),pair.publicKey));assert.ok(!rsaVerify(canonical+'x',rsaSign(canonical,pair.privateKey),pair.publicKey));
});
test('Alipay response verification preserves exact JSON bytes and parses nested escaped braces',()=>{
 const object='{ "code":"10000", "nested":{"x":"}\\\"{"} }',raw='{"alipay_trade_query_response": '+object+',"sign":"x"}';assert.equal(extractJsonObject(raw,raw.indexOf(':')+1),object);assert.throws(()=>extractJsonObject('{"x":',5));
});
test('domestic amounts use exact integer cents and reject exponent, sign and fractional cents',()=>{
 assert.equal(decimalMinor('29.01'),2901);assert.equal(decimalMinor('29'),2900);assert.equal(decimalMinor('0.1'),10);for(const v of ['1e3','-1','1.001',1.1,'NaN'])assert.equal(decimalMinor(v),-1);
});
test('vault metadata never returns existing plaintext and unknown fields cannot be revealed',async()=>{
 const config={get:(k,d)=>({STRIPE_SECRET_KEY:'sk_test_secret'}[k]??d)},svc=new ChannelConfigService(config,{},{});
 const result=await svc.list();assert.ok(!JSON.stringify(result).includes('sk_test_secret'));assert.equal(result.channels.find(c=>c.provider==='stripe').fields[0].configured,true);await assert.rejects(svc.secret('stripe','JWT_SECRET','password',{}));
});

for(const method of ['alipay','wechat_pay'])test(`Stripe finite checkout explicitly binds ${method} to its durable intent`,async()=>{
 const {FixedTermBillingService}=require('../dist/modules/billing/fixed-term.service');let params,planKey;
 const plan={id:'plan',code:'CNY_TERM',purchaseMode:'FIXED_TERM',pricingMode:'FIXED',termDays:30,termMinor:1200,currency:'cny',stripeTermPriceId:'price_term',seatsIncluded:3,trialDays:0,meters:[]};
 const org={id:'org',checkoutAttemptId:'attempt',stripeCustomerId:'cus_test'};
 const tx={$executeRaw:async()=>1,organization:{findUniqueOrThrow:async()=>org,update:async()=>org,updateMany:async()=>({count:1})},membership:{count:async()=>1},billingOperation:{findUnique:async()=>null,create:async({data})=>({...data,id:'op',createdAt:new Date()}),updateMany:async()=>({count:1})},operLog:{create:async()=>({})}};
 const db={withOrg:async(_,fn)=>fn(tx)},checkouts={reserve:async(_,__,key)=>{planKey=key;return org;}};
 const stripe={prices:{retrieve:async()=>({active:true,unit_amount:1200,currency:'cny',billing_scheme:'per_unit'})},checkout:{sessions:{create:async p=>{params=p;return{id:'cs_test',url:'https://checkout.stripe.test/synthetic',expires_at:Math.floor(Date.now()/1000)+1800};}}}};
 await new FixedTermBillingService(db,checkouts).checkout('org',plan,1,stripe,'https://app.example.test',{id:'actor',traceId:'trace'},method);
 assert.deepEqual(params.payment_method_types,[method]);assert.equal(params.mode,'payment');assert.ok(planKey.endsWith(':'+method));assert.equal(params.metadata.fixedTermOperationId,'op');
 if(method==='wechat_pay')assert.equal(params.payment_method_options.wechat_pay.client,'web');
});

test('Alipay adapter signs real gateway parameters and authenticates exact response bytes',async()=>{
 const {NativePaymentsService}=require('../dist/modules/billing/native-payments.service');
 const service=new NativePaymentsService({}, {}, {}),oldFetch=global.fetch;
 const values={ALIPAY_APP_ID:'synthetic_app',ALIPAY_PRIVATE_KEY:pair.privateKey,ALIPAY_PUBLIC_KEY:pair.publicKey,ALIPAY_ENV:'sandbox'};
 let tamper=false;
 try{
  global.fetch=async(url,options)=>{
   assert.equal(url,'https://openapi-sandbox.dl.alipaydev.com/gateway.do');
   const fields=Object.fromEntries(options.body),signature=fields.sign;delete fields.sign;
   assert.ok(rsaVerify(Object.keys(fields).sort().map(k=>`${k}=${fields[k]}`).join('&'),signature,pair.publicKey));
   const exact='{ "code":"10000", "out_trade_no":"order", "total_amount":"12.00" }';
   return new Response('{"alipay_trade_query_response":'+(tamper?exact.replace('12.00','13.00'):exact)+',"sign":'+JSON.stringify(rsaSign(exact,pair.privateKey))+'}',{status:200});
  };
  assert.equal((await service.alipay('alipay.trade.query',{out_trade_no:'order'},values)).total_amount,'12.00');
  tamper=true;await assert.rejects(service.alipay('alipay.trade.query',{out_trade_no:'order'},values),/签名无效/);
 }finally{global.fetch=oldFetch;}
});

test('WeChat adapter signs canonical HTTP request and verifies provider response headers',async()=>{
 const {NativePaymentsService}=require('../dist/modules/billing/native-payments.service');
 const service=new NativePaymentsService({}, {}, {}),oldFetch=global.fetch;
 const values={WECHAT_MCH_ID:'1900000001',WECHAT_SERIAL_NO:'merchant_serial',WECHAT_PRIVATE_KEY:pair.privateKey,WECHAT_PLATFORM_KEY_ID:'PUB_KEY_ID_SYNTHETIC',WECHAT_PLATFORM_PUBLIC_KEY:pair.publicKey};let tamper=false;
 try{
  global.fetch=async(url,options)=>{
   const path=new URL(url).pathname,authorization=options.headers.Authorization;
   const nonce=/nonce_str="([^"]+)"/.exec(authorization)[1],timestamp=/timestamp="([^"]+)"/.exec(authorization)[1],signature=/signature="([^"]+)"/.exec(authorization)[1];
   assert.ok(rsaVerify(`${options.method}\n${path}\n${timestamp}\n${nonce}\n${options.body}\n`,signature,pair.publicKey));
   const raw='{"code_url":"weixin://synthetic"}',responseNonce='response';
   return new Response(tamper?raw+' ':raw,{status:200,headers:{'Wechatpay-Timestamp':timestamp,'Wechatpay-Nonce':responseNonce,'Wechatpay-Serial':values.WECHAT_PLATFORM_KEY_ID,'Wechatpay-Signature':rsaSign(`${timestamp}\n${responseNonce}\n${raw}\n`,pair.privateKey)}});
  };
  assert.equal((await service.wechat('/v3/pay/transactions/native','POST',{out_trade_no:'order'},values)).code_url,'weixin://synthetic');
  tamper=true;await assert.rejects(service.wechat('/v3/pay/transactions/native','POST',{out_trade_no:'order'},values),/签名无效/);
 }finally{global.fetch=oldFetch;}
});
