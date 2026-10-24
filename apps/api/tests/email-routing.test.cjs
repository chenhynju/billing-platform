const {test}=require('node:test'),assert=require('node:assert/strict'),{createHmac}=require('node:crypto');
const {EmailDeliveryController}=require('../dist/modules/billing/email-delivery.controller');
const {EmailDeliveryService}=require('../dist/modules/billing/email-delivery.service');
const event=app=>({type:'email.delivered',created_at:'2026-10-24T00:00:00Z',data:{email_id:'synthetic',tags:{app}}});
test('foreign tagged receipts ignored only after no billing match; unknown/untagged retain retry',async()=>{
 const s=new EmailDeliveryService({withEmailReceiptLookup:async()=>[]});
 for(const app of ['collabspace','portfolio'])assert.deepEqual(await s.receive('e',event(app)),{received:true,ignored:true});
 for(const app of ['billandcharge',undefined,'unknown'])await assert.rejects(s.receive('e',event(app)),e=>e.getStatus()===503);
 let touched=false;const known=new EmailDeliveryService({withEmailReceiptLookup:async()=>[{id:'op',organizationId:'real-org'}],withOrg:async org=>{assert.equal(org,'real-org');touched=true;return {received:true};}});
 await known.receive('e',event('collabspace'));assert.ok(touched);
});
test('routed callbacks verify HMAC, timestamp, project/module; DB failure is not acknowledged',async()=>{
 const secret='s'.repeat(32),id='synthetic-event',body={eventId:id,app:'billandcharge',module:'billing_email',type:'email.delivered',emailId:'synthetic',occurredAt:'2026-10-24T00:00:00Z'};
 const req=(e=body,time=String(Math.floor(Date.now()/1000)))=>{const rawBody=Buffer.from(JSON.stringify(e));const h={'x-mail-event-id':id,'x-mail-timestamp':time,'x-mail-signature':createHmac('sha256',secret).update(`${time}.${id}.${rawBody}`).digest('hex')};return {rawBody,header:n=>h[n]};};
 let calls=0;const c=new EmailDeliveryController({get:()=>secret},{receive:async(i,e)=>{calls++;assert.equal(i,id);assert.equal(e.data.email_id,'synthetic');return {received:true};}});
 assert.deepEqual(await c.routed(req()),{received:true});
 for(const r of [req(body,'1'),req({...body,app:'collabspace'}),req({...body,module:'verification'})])await assert.rejects(c.routed(r),e=>e.getStatus()===401);
 const tampered=req();tampered.rawBody=Buffer.from('{}');await assert.rejects(c.routed(tampered),e=>e.getStatus()===401);assert.equal(calls,1);
 const broken=new EmailDeliveryController({get:()=>secret},{receive:async()=>{throw Error('db failed');}});await assert.rejects(broken.routed(req()),/db failed/);
});
