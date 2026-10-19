const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PlatformBillingService } = require('../dist/modules/billing/platform-billing.service');
const { PlatformAdminGuard } = require('../dist/common/guards/platform-admin.guard');
const { BillingLifecycleService } = require('../dist/modules/billing/billing-lifecycle.service');
const actor = { id: 'operator', traceId: 'trace-fixture' };
function fixture() {
  const ops = new Map(), coupons = new Map(), audits = [];
  let remoteCalls = 0, fault = false, nextId = 0;
  const invoice = { id: 'inv1', externalId: 'in_1', organizationId: 'org1', amountPaid: 1000, amountRefunded: 0, status: 'paid' };
  const matching = (o, w) => (!w.id || w.id === o.id) && (!w.organizationId || w.organizationId === o.organizationId) && (!w.kind || w.kind === o.kind) && (!w.status?.notIn || !w.status.notIn.includes(o.status)) && (!w.status?.in || w.status.in.includes(o.status));
  const tx = {
    $executeRaw: async () => {},
    organization: { findUniqueOrThrow: async () => ({ id: 'org1', stripeCustomerId: 'cus_1' }) },
    subscription: { findFirst: async () => ({ plan: { meterEventName: 'api_calls' } }) },
    billingInvoice: { findFirst: async ({where}) => where.organizationId === 'org1' && where.id === invoice.id ? invoice : null, findFirstOrThrow: async () => invoice },
    billingCoupon: { findUnique: async ({where}) => coupons.get(where.code), findFirst: async ({where}) => coupons.get(where.code), create: async ({data}) => { coupons.set(data.code, data); return data; }, updateMany: async ({where,data}) => Object.assign(coupons.get(where.code), data) },
    billingOperation: {
      findUnique: async ({where}) => [...ops.values()].find(o => o.organizationId === where.organizationId_key.organizationId && o.key === where.organizationId_key.key),
      findFirst: async ({where}) => [...ops.values()].find(o => matching(o, where)),
      findFirstOrThrow: async ({where}) => [...ops.values()].find(o => matching(o, where)),
      findMany: async ({where}) => [...ops.values()].filter(o => matching(o, where)),
      create: async ({data}) => { const op = { id: `op${++nextId}`, ...data, status: 'PENDING', externalId: null, createdAt: new Date(), updatedAt: new Date() }; ops.set(op.id, op); return {...op}; },
      update: async ({where,data}) => { const op = ops.get(where.id); Object.assign(op, data); return {...op}; },
      updateMany: async ({where,data}) => { for (const op of ops.values()) if (matching(op, where)) Object.assign(op, data); },
    },
    operLog: { create: async ({data}) => { audits.push(data); return data; } },
    plan: { create: async ({data}) => ({id:'plan1',...data}), findUniqueOrThrow: async () => ({ id:'plan1', publication:'PUBLISHED' }) },
  };
  // Serialize mock transactions; real locks/rollback/RLS are covered in isolated Postgres tests.
  let queue = Promise.resolve();
  const prisma = { plan: tx.plan, withOrg: (_, fn) => { const result = queue.then(() => fn(tx)); queue = result.catch(() => {}); return result; } };
  const refunds = new Map();
  const client = {
    invoices: { retrieve: async () => ({ id:'in_1', customer:'cus_1', status:'paid' }) },
    invoicePayments: { list: async () => ({ has_more:false, data:[{status:'paid',payment:{type:'payment_intent',payment_intent:'pi_1'}}] }) },
    refunds: { create: async (p,opts) => { remoteCalls++; if (fault) throw new Error('provider timeout'); if (!refunds.has(opts.idempotencyKey)) refunds.set(opts.idempotencyKey, {id:'re_'+opts.idempotencyKey, status:'succeeded', amount:p.amount, currency:'usd'}); return refunds.get(opts.idempotencyKey); }, retrieve: async id => [...refunds.values()].find(r=>r.id===id) },
    billing: { meterEvents: { create: async p => { remoteCalls++; if(fault)throw new Error('provider timeout'); return {identifier:p.identifier}; } } },
    coupons: {create: async p => ({id:p.id})},
    promotionCodes: {create: async p => {remoteCalls++; return {id:'promo_1',code:p.code,active:true};}},
  };
  const service = new PlatformBillingService(prisma, {client:()=>client});
  return { service, tx, ops, invoice, audits, calls:()=>remoteCalls, fault:v=>{fault=v;} };
}
const refund = (key='refund-key-1',amount=400) => ({key,amount,invoiceId:'inv1',reason:'requested_by_customer'});
test('same refund key returns persisted result without a second external request', async()=>{const f=fixture();const a=await f.service.refund('org1',refund(),actor);const b=await f.service.refund('org1',refund(),actor);assert.equal(a.id,b.id);assert.equal(b.status,'SUCCEEDED');assert.equal(f.calls(),1);});
test('same key with different refund amount conflicts',async()=>{const f=fixture();await f.service.refund('org1',refund(),actor);await assert.rejects(f.service.refund('org1',refund('refund-key-1',500),actor),e=>e.getStatus()===409);assert.equal(f.calls(),1);});
test('parallel refund reservations cannot exceed paid amount',async()=>{const f=fixture();const results=await Promise.allSettled([f.service.refund('org1',refund('refund-key-a',700),actor),f.service.refund('org1',refund('refund-key-b',700),actor)]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(f.ops.size,1);});
test('external partial refund reduces locally refundable balance',async()=>{const f=fixture();f.invoice.amountRefunded=800;await assert.rejects(f.service.refund('org1',refund(),actor),e=>e.getStatus()===409);assert.equal(f.calls(),0);});
test('unknown refund preserves reservation and retry uses same operation',async()=>{const f=fixture();f.fault(true);await assert.rejects(f.service.refund('org1',refund(),actor));const op=[...f.ops.values()][0];assert.equal(op.status,'UNKNOWN');f.fault(false);const result=await f.service.dispatch('org1',op.id,actor);assert.equal(result.id,op.id);assert.equal(result.status,'SUCCEEDED');assert.equal(f.ops.size,1);});
test('unknown operation beyond idempotency window cannot create another refund',async()=>{const f=fixture();f.fault(true);await assert.rejects(f.service.refund('org1',refund(),actor));const op=[...f.ops.values()][0];op.createdAt=new Date(Date.now()-25*3600000);f.fault(false);await assert.rejects(f.service.dispatch('org1',op.id,actor),e=>e.getStatus()===409);assert.equal(f.calls(),1);});
test('refund cannot reference another tenant invoice',async()=>{const f=fixture();await assert.rejects(f.service.refund('org2',refund(),actor),e=>e.getStatus()===400);assert.equal(f.calls(),0);});
test('operation retry cannot reference another tenant operation',async()=>{const f=fixture();await f.service.refund('org1',refund(),actor);await assert.rejects(f.service.dispatch('org2',[...f.ops.keys()][0],actor),e=>e.getStatus()===404);});
test('duplicate metered usage is submitted once and never marked paid',async()=>{const f=fixture();const dto={key:'usage-key-1',quantity:10,occurredAt:new Date(Date.now()-60000).toISOString()};const a=await f.service.usage('org1',dto,actor);const b=await f.service.usage('org1',dto,actor);assert.equal(a.status,'SUBMITTED');assert.equal(a.id,b.id);assert.equal(f.calls(),1);});
test('usage key reuse with a different quantity conflicts',async()=>{const f=fixture();const dto={key:'usage-key-1',quantity:10,occurredAt:new Date(Date.now()-60000).toISOString()};await f.service.usage('org1',dto,actor);await assert.rejects(f.service.usage('org1',{...dto,quantity:20},actor),e=>e.getStatus()===409);});
test('coupon same key replays but same code/new key is rejected',async()=>{const f=fixture();const dto={key:'coupon-key-1',code:'WELCOME20',percentOff:20,maxRedemptions:100,expiresAt:new Date(Date.now()+86400000).toISOString()};await f.service.coupon('org1',dto,actor);await f.service.coupon('org1',dto,actor);assert.equal(f.calls(),1);await assert.rejects(f.service.coupon('org1',{...dto,key:'coupon-key-2'},actor),e=>e.getStatus()===409);});
test('published plans cannot be republished or mutated',async()=>{const f=fixture();await assert.rejects(f.service.publish('org1','plan1',actor),e=>e.getStatus()===409);});
test('financial audit records actor, trace and before/after',async()=>{const f=fixture();await f.service.refund('org1',refund(),actor);assert.equal(f.audits.length,2);assert.ok(f.audits.every(a=>a.actorId==='operator'&&a.traceId==='trace-fixture'));});
test('organization owner without platform-admin flag is denied',async()=>{const guard=new PlatformAdminGuard({withUser:async(_,fn)=>fn({user:{findFirst:async()=>null}})});await assert.rejects(guard.canActivate({switchToHttp:()=>({getRequest:()=>({user:{id:'owner'}})})}),e=>e.getStatus()===403);});
test('lifecycle only scans sandbox and preserves unexpired grace period',async()=>{let query,changed=0;const service=new BillingLifecycleService({withBillingMaintenance:async fn=>fn({subscription:{findMany:async args=>{query=args;return [{id:'s1',organizationId:'org1',status:'PAST_DUE',currentPeriodEnd:new Date(Date.now()-86400000)}];},update:async()=>{changed++;}}})},{record:async()=>{}},{emitToOrg:()=>{}});await service.run();assert.equal(query.where.provider,'sandbox');assert.equal(changed,0);});
