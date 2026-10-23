const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {EmailDeliveryController}=require('../dist/modules/billing/email-delivery.controller');
const secret='whsec_'+Buffer.from('synthetic-webhook-test-key-123456').toString('base64');
function request(event,id='msg_test',timestamp=String(Math.floor(Date.now()/1000))){const rawBody=Buffer.from(JSON.stringify(event));return {rawBody,headers:{'svix-id':id,'svix-timestamp':timestamp,'svix-signature':'v1,'+createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(id+'.'+timestamp+'.'+rawBody.toString()).digest('base64')}};}
test('Resend valid raw signature reaches business handler',async()=>{let called=0;const c=new EmailDeliveryController({get:()=>secret},{receive:async(id,event)=>{called++;assert.equal(id,'msg_test');assert.equal(event.type,'email.delivered');return {received:true};}});assert.deepEqual(await c.webhook(request({type:'email.delivered',data:{email_id:'email_test'}})),{received:true});assert.equal(called,1);});
test('tampered payload, expired timestamp and missing headers are rejected before business writes',async()=>{const c=new EmailDeliveryController({get:()=>secret},{receive:async()=>{throw Error('Must not reach business writes');}});const req=request({type:'email.delivered'});req.rawBody=Buffer.from('{}');for(const r of [req,request({},'msg_old','1'),{rawBody:Buffer.from('{}'),headers:{}}])await assert.rejects(c.webhook(r),e=>e.getStatus()===401);});
test('missing signing configuration fails closed',async()=>{const c=new EmailDeliveryController({get:()=>undefined},{});await assert.rejects(c.webhook(request({})),e=>e.getStatus()===503);});
