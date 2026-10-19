const {test}=require('node:test');
const assert=require('node:assert/strict');
const {normalizeBenefits,monthStart}=require('../dist/modules/billing/benefits');
const defs=[['export_data','BOOLEAN'],['records','LIMIT'],['api_calls','QUOTA'],['support','LEVEL']].map(([key,kind])=>({key,kind,name:key,unit:'次',options:kind==='LEVEL'?['社区','邮件','专属']:[]}));
test('typed benefits preserve false, zero, unlimited and a definition snapshot',()=>{
 const data=normalizeBenefits({export_data:{value:false},records:{value:null},api_calls:{value:0,period:'MONTH'},support:{value:'邮件'}},defs);
 assert.equal(data.export_data.value,false);assert.equal(data.records.value,null);assert.equal(data.api_calls.value,0);assert.equal(data.support.definition.name,'support');
 defs[0].name='renamed';assert.equal(data.export_data.definition.name,'export_data');
});
test('catalog rejects unknown keys, wrong types, illegal periods and forged snapshots',()=>{
 for(const input of [{unknown:{value:true}},{export_data:{value:'true'}},{records:{value:-1}},{records:{value:1.5}},{records:{value:2,period:'MONTH'}},{api_calls:{value:10}},{support:{value:'无效'}},{support:{value:'邮件',definition:{kind:'BOOLEAN'}}}])assert.throws(()=>normalizeBenefits(input,defs),e=>e.getStatus()===400);
});
test('UTC month boundaries are deterministic',()=>{assert.equal(monthStart(new Date('2026-10-31T23:59:59Z')).toISOString(),'2026-10-01T00:00:00.000Z');assert.equal(monthStart(new Date('2026-11-01T00:00:00Z')).toISOString(),'2026-11-01T00:00:00.000Z');});

test('inherited object names are denied as absent benefits instead of throwing a server error',async()=>{
 const {BenefitsService}=require('../dist/modules/billing/benefits.service');
 const service=new BenefitsService({});
 const tx={entitlement:{findUnique:async()=>({plan:{code:'FREE',benefits:{}}})},$executeRaw:async()=>{},benefitUsage:{findUnique:async()=>null}};
 for(const key of ['constructor','toString','absent']) {
  await assert.rejects(service.assertInTransaction(tx,'org1',key),e=>e.getStatus?.()===403);
  await assert.rejects(service.consumeInTransaction(tx,'org1',key,1,'business-key-1'),e=>e.getStatus?.()===403);
 }
});
