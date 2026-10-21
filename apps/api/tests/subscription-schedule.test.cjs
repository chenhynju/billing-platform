const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {SubscriptionChangesService}=require('../dist/modules/billing/subscription-changes.service');

function fixture({lostResponse=false,foreign=false}={}){
 const remote={id:'sub_test',customer:'cus_test',status:'active',cancel_at_period_end:false,pending_update:null,schedule:null,items:{data:[{id:'si_test',price:{id:'price_old'},quantity:3,current_period_start:1,current_period_end:2}]}};
 const base=createHash('sha256').update(JSON.stringify({id:remote.id,status:remote.status,items:[{id:'si_test',price:'price_old',quantity:3,start:1,end:2}],cancel:false})).digest('hex');
 const op={id:'op_test',organizationId:'org_test',status:'PENDING',kind:'CHANGE',createdAt:new Date(),attempts:0,payload:{subscriptionId:'sub_test',customerId:'cus_test',targetPlanId:'plan_test',base,price:'price_new',quantity:2,dto:{timing:'period_end',interval:'monthly'},expiresAt:Date.now()+60000,periodStart:1,periodEnd:2,currentItems:[{price:'price_old',quantity:3}],targetMeters:[]}};
 const tx={$executeRaw:async()=>{},billingOperation:{findFirstOrThrow:async()=>structuredClone(op),update:async({data})=>{Object.assign(op,data);return structuredClone(op);},updateMany:async({where,data})=>{if(where.leaseToken!==op.leaseToken)return {count:0};Object.assign(op,data);return {count:1};}},plan:{findUniqueOrThrow:async()=>({publication:'PUBLISHED',status:'NORMAL',seatBased:true,maxProjects:10})},membership:{count:async()=>1},project:{count:async()=>0},operLog:{create:async()=>{}}};
 let schedule,creates=0,phaseWrites=0,first=true;
 const client={subscriptions:{retrieve:async()=>structuredClone(remote)},subscriptionSchedules:{
  create:async(params,options)=>{assert.deepEqual(params,{from_subscription:'sub_test'});assert.match(options.idempotencyKey,/:schedule:v2$/);if(schedule)return structuredClone(schedule);creates++;schedule={id:'sched_test',metadata:{}};remote.schedule=schedule.id;if(lostResponse&&first){first=false;throw Error('lost response');}return structuredClone(schedule);},
  retrieve:async()=>structuredClone(schedule),
  update:async(id,params)=>{assert.equal(id,schedule.id);assert.equal(op.externalId,id);if(params.metadata)schedule.metadata=params.metadata;if(params.phases){phaseWrites++;assert.deepEqual(schedule.metadata,{billingOperationId:op.id,organizationId:op.organizationId});assert.deepEqual(params.phases[1].duration,{interval:'month',interval_count:1});}return structuredClone(schedule);}
 }};
 if(foreign){schedule={id:'sched_foreign',metadata:{billingOperationId:'other',organizationId:'org_test'}};remote.schedule=schedule.id;}
 return {service:new SubscriptionChangesService({withOrg:async(_,fn)=>fn(tx)},{client:()=>client}),op,counts:()=>({creates,phaseWrites})};
}
test('Schedule separates migration from metadata and persists ownership before phases',async()=>{const f=fixture();const result=await f.service.confirm('org_test','op_test',{id:'actor'});assert.equal(result.result.state,'SCHEDULED');assert.deepEqual(f.counts(),{creates:1,phaseWrites:1});});
test('lost Schedule create response recovers only through original idempotent request',async()=>{const f=fixture({lostResponse:true});await assert.rejects(f.service.confirm('org_test','op_test',{}),/lost response/);assert.equal(f.op.status,'UNKNOWN');assert.equal(f.op.externalId,undefined);await f.service.confirm('org_test','op_test',{});assert.deepEqual(f.counts(),{creates:1,phaseWrites:1});});
test('foreign Schedule is never adopted or overwritten',async()=>{const f=fixture({foreign:true});await assert.rejects(f.service.confirm('org_test','op_test',{}),e=>e.getStatus()===409);assert.deepEqual(f.counts(),{creates:0,phaseWrites:0});});
