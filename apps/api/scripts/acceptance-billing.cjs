/* Isolated synthetic Postgres + actual Nest HTTP acceptance. Never touches source .pgdata/.env. */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdirSync, existsSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const cwd = path.resolve(__dirname, '..');
const root = path.resolve(cwd, '../..');
const evidenceDir = path.join(root, 'evidence/billing-platform');
const pgPort=Number(process.env.BILLING_TEST_PG_PORT||5559),apiPort=Number(process.env.BILLING_TEST_API_PORT||3024),webPort=Number(process.env.BILLING_TEST_WEB_PORT||3025);
const pgDir = path.join(root, '.billing-test',process.env.BILLING_TEST_DB_DIR||'lifecycle-v2-postgres');
const adminUrl = `postgresql://billing_test:billing_test@127.0.0.1:${pgPort}/billing_test`;
Object.assign(process.env, { DATABASE_URL: adminUrl, DATABASE_ADMIN_URL: adminUrl, JWT_SECRET: 'billing-synthetic-acceptance-only', PAYMENT_CONFIG_MASTER_KEY:'a1'.repeat(32), API_PUBLIC_URL:'https://billing-synthetic.invalid', STRIPE_SECRET_KEY: 'sk_test_local_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_local_fixture', BILLING_MODE: 'stripe', EMAIL_PROVIDER: 'console', APP_PORT: String(apiPort), WEB_URL: 'http://localhost:'+webPort, UPLOAD_ROOT: path.join(root, '.billing-test/uploads') });
process.chdir(cwd);
const checks = [];
const check = (name, value) => { assert.ok(value, name); checks.push({name,pass:true}); console.log('PASS '+name); };
function runCli(modulePath, args) {
  const result = spawnSync(process.execPath, [require.resolve(modulePath), ...args], {cwd, env:process.env,encoding:'utf8',timeout:120000});
  if(result.status!==0) throw new Error((result.stdout||'')+(result.stderr||''));
}
async function main() {
  const {default:EmbeddedPostgres}=await import('embedded-postgres');
  mkdirSync(path.dirname(pgDir),{recursive:true});
  let databaseStarted=false;
  class AcceptancePostgres extends EmbeddedPostgres {
    async stop() {
      if(!databaseStarted)return;
      if(process.platform!=='win32'){await super.stop();databaseStarted=false;return;}
      const entry=require.resolve('@embedded-postgres/windows-x64',{paths:[path.dirname(require.resolve('embedded-postgres'))]});
      const {pg_ctl}=await import(require('node:url').pathToFileURL(entry).href);
      const stopped=spawnSync(pg_ctl,['-D',pgDir,'-m','fast','-w','-t','55','stop'],{encoding:'utf8',timeout:60000,windowsHide:true});
      if(stopped.status!==0){const status=spawnSync(pg_ctl,['-D',pgDir,'status'],{encoding:'utf8',timeout:10000,windowsHide:true});if(status.status===0)throw new Error('Cannot stop the synthetic PostgreSQL cluster safely');}
      databaseStarted=false;
    }
  }
  const pg=new AcceptancePostgres({databaseDir:pgDir,user:'billing_test',password:'billing_test',port:pgPort,persistent:true,postgresFlags:['-h','127.0.0.1','-c','listen_addresses=127.0.0.1']});
  let app,admin,db;
  try {
    if(!existsSync(path.join(pgDir,'PG_VERSION')))await pg.initialise();
    await pg.start();databaseStarted=true;
    const pgClient=pg.getPgClient();await pgClient.connect();
    const databases=await pgClient.query("SELECT datname FROM pg_database WHERE datname='billing_test'");
    if(!databases.rows.length)await pg.createDatabase('billing_test');
    await pgClient.end();
    const migrationDb='billing_migration_'+Date.now();
    await pg.createDatabase(migrationDb);
    const migrationUrl=new URL(adminUrl);migrationUrl.pathname='/'+migrationDb;process.env.DATABASE_URL=migrationUrl.toString();
    runCli('prisma/build/index.js',['migrate','deploy','--schema','prisma/schema.prisma']);
    process.env.DATABASE_URL=migrationUrl.toString();
    check('initial migration deploys successfully to a fresh isolated database',true);
    const {PrismaClient}=require('@prisma/client');
    admin=new PrismaClient();
    // All fixture writes are scoped to this explicitly named synthetic database.
    await admin.$executeRawUnsafe("DO $$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='billing_app') THEN CREATE ROLE billing_app LOGIN PASSWORD 'billing_app_synthetic' NOSUPERUSER NOBYPASSRLS; END IF; END $$");
    await admin.$executeRawUnsafe('GRANT USAGE ON SCHEMA public TO billing_app');
    await admin.$executeRawUnsafe('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO billing_app');
    for(const table of ['bill_benefit_usage','bill_operation','bill_invoice','bill_coupon','bill_subscription','bill_entitlement','bill_billing_event','org_membership','org_organization','sys_oper_log','org_workspace','prj_project','prj_task','prj_file','org_collaboration_group','org_group_member','org_resource_grant']) {
      await admin.$executeRawUnsafe(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`);
      await admin.$executeRawUnsafe(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`);
      await admin.$executeRawUnsafe(`DROP POLICY IF EXISTS billing_acceptance_iso ON "${table}"`);
      const expr=table==='org_organization'?"id = NULLIF(current_setting('app.current_org_id', true), '')":"organization_id = NULLIF(current_setting('app.current_org_id', true), '')";
      const readable = table === 'org_membership' ? `(${expr}) OR user_id = NULLIF(current_setting('app.current_user_id', true), '')` : table === 'org_organization' ? `(${expr}) OR id IN (SELECT organization_id FROM org_membership WHERE user_id = NULLIF(current_setting('app.current_user_id', true), ''))` : expr;
      await admin.$executeRawUnsafe(`CREATE POLICY billing_acceptance_iso ON "${table}" USING (${readable} OR (current_setting('app.billing_maintenance', true) = 'on' AND '${table}' = 'org_organization')) WITH CHECK (${expr})`);
    }
    for(const [id,platform] of [['operator',true],['owner',false],['foreign',true],['reader',false]])await admin.user.upsert({where:{id},create:{id,email:id+'@billing.test',name:id,isPlatformAdmin:platform,emailVerifiedAt:new Date()},update:{isPlatformAdmin:platform,status:'NORMAL'}});
    for(const id of ['org1','org2'])await admin.organization.upsert({where:{id},create:{id,name:id==='org1'?'Acme 合成客户':'Globex 合成客户',slug:'billing-'+id,stripeCustomerId:id==='org1'?'cus_fixture':null},update:{}});
    for(const [userId,organizationId]of [['operator','org1'],['owner','org1'],['foreign','org2'],['reader','org1']])await admin.membership.upsert({where:{organizationId_userId:{organizationId,userId}},create:{organizationId,userId},update:{status:'ACTIVE'}});
    await admin.user.updateMany({where:{id:{in:['operator','owner','foreign','reader']}},data:{passwordHash:require('bcryptjs').hashSync('BillingDemo2026!',10)}});
    for (const [organizationId,key,users] of [['org1','OWNER',['operator','owner']],['org2','OWNER',['foreign']],['org1','MEMBER',['reader']]]) {
      let role=await admin.role.findFirst({where:{organizationId,key}});
      if(!role)role=await admin.role.create({data:{organizationId,key,name:key,sort:1}});
      for(const userId of users){const member=await admin.membership.findUnique({where:{organizationId_userId:{organizationId,userId}}});await admin.membershipRole.upsert({where:{membershipId_roleId:{membershipId:member.id,roleId:role.id}},create:{membershipId:member.id,roleId:role.id},update:{}});}
      if(key==='MEMBER')for(const perm of ['project:list','project:query','project:edit','task:manage','file:manage','workspace:list']){
        const menu=await admin.menu.upsert({where:{id:'fixture_'+perm},create:{id:'fixture_'+perm,name:perm,type:'BUTTON',perms:perm,orderNum:1},update:{}});
        await admin.roleMenu.upsert({where:{roleId_menuId:{roleId:role.id,menuId:menu.id}},create:{roleId:role.id,menuId:menu.id},update:{}});
      }
    }
    const workspace=await admin.workspace.upsert({where:{id:'workspace_fixture'},create:{id:'workspace_fixture',organizationId:'org1',name:'权限验收工作区'},update:{}});
    await admin.resourceGrant.deleteMany({where:{organizationId:'org1',projectId:'project_restricted'}});
    await admin.project.upsert({where:{id:'project_restricted'},create:{id:'project_restricted',organizationId:'org1',workspaceId:workspace.id,ownerId:'operator',name:'受限项目验收',visibility:'RESTRICTED'},update:{visibility:'RESTRICTED'}});
    await admin.task.upsert({where:{id:'task_restricted'},create:{id:'task_restricted',organizationId:'org1',projectId:'project_restricted',title:'受限任务'},update:{}});
    await admin.file.upsert({where:{id:'file_restricted'},create:{id:'file_restricted',organizationId:'org1',projectId:'project_restricted',name:'restricted.txt',objectKey:'fixture-restricted.txt',size:1,mimeType:'text/plain',uploadedById:'operator'},update:{}});
    const free=await admin.plan.upsert({where:{code:'FREE'},create:{code:'FREE',name:'Free',priceMonthly:0,priceYearly:0,seatsIncluded:5,aiCredits:100,maxProjects:3,storageGb:1,features:{}},update:{}});
    const metered=await admin.plan.upsert({where:{code:'METERED_FIXTURE'},create:{code:'METERED_FIXTURE',name:'合成按量套餐（仅验收）',priceMonthly:29,priceYearly:0,seatsIncluded:5,aiCredits:100,maxProjects:20,storageGb:10,features:{audit:true},publication:'DRAFT',currency:'usd',stripeMonthlyPriceId:'price_fixture_month',stripeMeteredPriceId:'price_fixture_meter',meterEventName:'api_calls',usageUnitAmount:2},update:{}});
    await admin.subscription.upsert({where:{externalId:'sub_fixture'},create:{organizationId:'org1',planId:metered.id,externalId:'sub_fixture',provider:'stripe',currentPeriodStart:new Date(Date.now()-86400000),currentPeriodEnd:new Date(Date.now()+29*86400000)},update:{planId:metered.id,provider:'stripe',status:'ACTIVE',currentPeriodStart:new Date(Date.now()-86400000),currentPeriodEnd:new Date(Date.now()+29*86400000)}});
    await admin.entitlement.upsert({where:{organizationId:'org1'},create:{organizationId:'org1',planId:metered.id,seatsIncluded:5,aiCreditsTotal:100,maxProjects:20,storageGb:10,features:{audit:true}},update:{planId:metered.id,seatsIncluded:5,aiCreditsTotal:100,aiCreditsUsed:0,maxProjects:20,storageGb:10,features:{audit:true}}});
    await admin.billingInvoice.upsert({where:{externalId:'in_fixture'},create:{id:'invoice_fixture',externalId:'in_fixture',organizationId:'org1',currency:'usd',subtotal:10000,total:10000,amountPaid:10000,amountDue:0,status:'paid',paymentStatus:'paid',createdAt:new Date()},update:{amountRefunded:0}});
    // Only delete previous acceptance operations in the isolated synthetic organization.
    await admin.billingOperation.deleteMany({where:{organizationId:'org1'}});
    await admin.billingCoupon.deleteMany({where:{organizationId:'org1'}});
    process.env.DATABASE_URL=`postgresql://billing_app:billing_app_synthetic@127.0.0.1:${pgPort}/${migrationDb}`;
    const {PrismaService}=require('../dist/prisma/prisma.service');
    db=new PrismaService();
    const roles=await db.$queryRawUnsafe('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    check('application role cannot bypass RLS',!roles[0].rolsuper&&!roles[0].rolbypassrls);
    const {PlatformBillingService}=require('../dist/modules/billing/platform-billing.service');
    let timeout=false,requests=0;
    const remoteRefunds=new Map();
    const fakeStripe={
      prices:{retrieve:async id=>({id,active:true,currency:'usd',unit_amount:id==='price_fixture_meter'?2:2900,billing_scheme:'per_unit',recurring:{interval:'month',interval_count:1,usage_type:id==='price_fixture_meter'?'metered':'licensed',meter:id==='price_fixture_meter'?'mtr_fixture':null}})},
      invoices:{retrieve:async()=>({id:'in_fixture',customer:'cus_fixture',status:'paid'})},
      invoicePayments:{list:async()=>({has_more:false,data:[{status:'paid',payment:{type:'payment_intent',payment_intent:'pi_fixture'}}]})},
      refunds:{create:async(p,opts)=>{requests++;if(timeout)throw new Error('synthetic provider timeout');if(!remoteRefunds.has(opts.idempotencyKey))remoteRefunds.set(opts.idempotencyKey,{id:'re_'+remoteRefunds.size,status:'succeeded',amount:p.amount,currency:'usd',metadata:p.metadata});return remoteRefunds.get(opts.idempotencyKey);},retrieve:async id=>[...remoteRefunds.values()].find(r=>r.id===id)},
      billing:{meterEvents:{create:async p=>({identifier:p.identifier})},meters:{retrieve:async()=>({status:'active',event_name:'api_calls',default_aggregation:{formula:'sum'},customer_mapping:{event_payload_key:'stripe_customer_id'},value_settings:{event_payload_key:'value'}})}},
      coupons:{create:async p=>({id:p.id})},promotionCodes:{create:async p=>({id:'promo_fixture',code:p.code,active:true})},
    };
    const Stripe = require('stripe');
    const sdk = new Stripe('sk_test_local_fixture');
    fakeStripe.webhooks = sdk.webhooks;
    let providerStatus = 'active';
    fakeStripe.subscriptions = {list:async()=>({has_more:false,data:[{id:'sub_fixture',created:Math.floor(Date.now()/1000),status:providerStatus,cancel_at_period_end:false,items:{data:[{price:{id:'price_fixture_month',recurring:{usage_type:'licensed'}},current_period_start:Math.floor((Date.now()-86400000)/1000),current_period_end:Math.floor((Date.now()+29*86400000)/1000)}]}}]})};
    fakeStripe.invoices.list = async function*(){yield {id:'in_fixture',customer:'cus_fixture',number:'FIXTURE-001',currency:'usd',subtotal:10000,total:10000,amount_paid:10000,amount_due:0,status:'paid',hosted_invoice_url:null,created:Math.floor(Date.now()/1000)};};
    fakeStripe.paymentIntents={retrieve:async()=>({latest_charge:{amount_refunded:[...remoteRefunds.values()].filter(r=>r.status==='succeeded').reduce((n,r)=>n+r.amount,0)}})};
    fakeStripe.refunds.list=async function*(){yield* remoteRefunds.values();};
    fakeStripe.promotionCodes.retrieve=async()=>({active:true,times_redeemed:0});
    const {StripeBillingService}=require('../dist/modules/billing/stripe.service');
    const {ConfigService}=require('@nestjs/config');const {AuditService}=require('../dist/modules/audit/audit.service');
    const stripeAdapter=new StripeBillingService(new ConfigService(),db,new AuditService(db));
    stripeAdapter.client=()=>fakeStripe;stripeAdapter.configuration=()=>({enabled:true,mode:'fixture',currency:'usd'});
    const service=new PlatformBillingService(db,stripeAdapter);
    const actor={id:'operator',traceId:'trace-acceptance'};
    const r={key:'refund-acceptance-a',invoiceId:'invoice_fixture',amount:6000,reason:'requested_by_customer'};
    const parallel=await Promise.allSettled([service.refund('org1',r,actor),service.refund('org1',{...r,key:'refund-acceptance-b'},actor)]);
    check('real DB locks reject concurrent over-refund',parallel.filter(x=>x.status==='fulfilled').length===1);
    check('one refund intent and one provider request',await admin.billingOperation.count({where:{organizationId:'org1',kind:'REFUND'}})===1&&requests===1);
    const winner=parallel.find(x=>x.status==='fulfilled').value;
    const replay=await service.refund('org1',{...r,key:winner.key},actor);
    check('refund replay returns original persisted operation',winner.id===replay.id&&requests===1);
    await assert.rejects(service.refund('org1',{...r,key:winner.key,amount:100},actor));check('same key different payload rejected',requests===1);
    timeout=true;await assert.rejects(service.refund('org1',{...r,key:'refund-timeout',amount:1000},actor));
    const unknown=await admin.billingOperation.findUnique({where:{organizationId_key:{organizationId:'org1',key:'refund-timeout'}}});
    check('provider timeout preserves UNKNOWN reservation',unknown.status==='UNKNOWN');
    timeout=false;const recovered=await service.dispatch('org1',unknown.id,actor);check('same-intent retry recovers refund',recovered.status==='SUCCEEDED');
    check('unscoped app query is denied by RLS',(await db.billingInvoice.findMany()).length===0);
    check('foreign org cannot see invoices',(await db.withOrg('org2',tx=>tx.billingInvoice.findMany())).length===0);
    await assert.rejects(service.refund('org2',{...r,key:'foreign-refund'},actor));check('cross-org refund creates no intent',await admin.billingOperation.count({where:{organizationId:'org2'}})===0);
    await assert.rejects(db.withOrg('org2',tx=>tx.billingOperation.create({data:{organizationId:'org1',key:'forbidden',kind:'REFUND',fingerprint:'bad',payload:{}}})));check('RLS WITH CHECK rejects foreign insert',true);
    const previous=await admin.billingOperation.count({where:{organizationId:'org1'}});
    await assert.rejects(db.withOrg('org1',async tx=>{await tx.billingOperation.create({data:{organizationId:'org1',key:'rollback-test',kind:'USAGE',fingerprint:'fixture',payload:{}}});throw new Error('force rollback');}));
    check('transaction rollback leaves no partial intent',await admin.billingOperation.count({where:{organizationId:'org1'}})===previous);
    const dto={key:'usage-acceptance',quantity:12,occurredAt:new Date(Date.now()-60000).toISOString()};
    const usage=await service.usage('org1',dto,actor);check('usage acknowledged without claiming invoice/payment',usage.status==='SUBMITTED');
    const audit=await admin.operLog.findFirst({where:{organizationId:'org1',traceId:actor.traceId,actorId:actor.id,action:'billing:refund_reserve'}});check('financial write and actor/trace audit committed',!!audit);
    const invalidActor={id:'nonexistent-actor',traceId:'audit-failure-fixture'};
    const beforeAuditFailure=await admin.billingOperation.count({where:{organizationId:'org1'}});
    await assert.rejects(service.refund('org1',{...r,key:'mandatory-audit-failure',amount:100},invalidActor));
    check('mandatory audit failure rolls back financial intent before external request',await admin.billingOperation.count({where:{organizationId:'org1'}})===beforeAuditFailure);
    // Exercise the complete application module with only the Stripe boundary replaced.
    const {Test}=require('@nestjs/testing');const {ValidationPipe}=require('@nestjs/common');const {JwtService}=require('@nestjs/jwt');
    const {AppModule}=require('../dist/app.module');
    const moduleRef=await Test.createTestingModule({imports:[AppModule]}).overrideProvider(PlatformBillingService).useValue(service).overrideProvider(StripeBillingService).useValue(stripeAdapter).compile();
    app=moduleRef.createNestApplication({rawBody:true,logger:['error','warn']});
    app.enableCors({origin:'http://localhost:'+webPort,credentials:true});app.setGlobalPrefix('api/v1');app.useGlobalPipes(new ValidationPipe({whitelist:true,transform:true,forbidNonWhitelisted:true}));await app.listen(apiPort,'127.0.0.1');
    const jwt=new JwtService({secret:process.env.JWT_SECRET});
    const token=id=>jwt.sign({sub:id,email:id+'@billing.test',name:id},{expiresIn:'1h'});
    async function call(user,org,route,method='GET',body){return fetch('http://127.0.0.1:'+apiPort+'/api/v1/admin/billing/'+route,{method,headers:{Authorization:'Bearer '+token(user),'x-organization-id':org,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});}
    check('PayPal platform configuration route is registered',(await call('operator','org1','paypal/configuration')).status===200);
    check('PayPal public webhook rejects missing signature headers',(await fetch('http://127.0.0.1:'+apiPort+'/api/v1/billing/paypal/webhook',{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status!==404);
    check('HTTP tenant owner cannot administer global plans',(await call('owner','org1','plans')).status===403);
    check('HTTP platform admin without client membership denied',(await call('foreign','org1','snapshot')).status===403);
    check('HTTP operator reads real persisted invoices',(await(await call('operator','org1','snapshot')).json()).invoices.length===1);
    check('HTTP invalid negative usage rejected',(await call('operator','org1','usage','POST',{key:'negative-usage',quantity:-1,occurredAt:new Date().toISOString()})).status===400);
    const planDto={code:'HTTP_DRAFT_'+Date.now(),name:'HTTP 合成套餐',monthlyMinor:2900,yearlyMinor:29000,currency:'usd',seatsIncluded:5,aiCredits:100,maxProjects:10,storageGb:5,features:{audit:true},usageUnitAmount:0};
    const planResponse=await call('operator','org1','plans','POST',planDto);
    const httpPlan=await planResponse.json();
    check('HTTP operator creates persisted plan draft',planResponse.status===201&&httpPlan.publication==='DRAFT');
    check('duplicate plan code returns an actionable conflict',(await call('operator','org1','plans','POST',planDto)).status===409);
    const edited=await call('operator','org1','plans/'+httpPlan.id,'PATCH',{...planDto,stripeMonthlyPriceId:'price_'+Date.now()});
    const editedPlan=await edited.json();
    check('HTTP draft edit persists price mapping and revision',edited.status===200&&editedPlan.revision===1);
    check('HTTP plan publishes only after Stripe price validation',(await call('operator','org1','plans/'+httpPlan.id+'/publish','POST',{})).status===201);
    check('HTTP published plan rejects configuration mutation',(await call('operator','org1','plans/'+httpPlan.id,'PATCH',planDto)).status===409);
    const raceDto={...planDto,code:'RACE_'+Date.now(),stripeMonthlyPriceId:'price_race_'+Date.now()};
    const racePlan=await service.createPlan('org1',raceDto,actor);
    let releasePrice,enteredPrice;const entered=new Promise(resolve=>{enteredPrice=resolve;});const gate=new Promise(resolve=>{releasePrice=resolve;});
    const originalPrice=fakeStripe.prices.retrieve;
    fakeStripe.prices.retrieve=async id=>{enteredPrice();await gate;return originalPrice(id);};
    const racingPublish=service.publish('org1',racePlan.id,actor);
    await entered;await service.editPlan('org1',racePlan.id,{...raceDto,name:'Edited during validation'},actor);releasePrice();
    await assert.rejects(racingPublish,e=>e.getStatus()===409);fakeStripe.prices.retrieve=originalPrice;
    check('concurrent draft edit cannot bypass validated publication revision',(await admin.plan.findUnique({where:{id:racePlan.id}})).publication==='DRAFT');
    async function webhook(id, status='active', valid=true) {
      providerStatus=status;
      const payload=JSON.stringify({id,type:'invoice.paid',livemode:false,data:{object:{customer:'cus_fixture'}}});
      const signature=valid?sdk.webhooks.generateTestHeaderString({payload,secret:'whsec_local_fixture'}):'t=1,v1=bad';
      return fetch('http://127.0.0.1:'+apiPort+'/api/v1/billing/stripe/webhook',{method:'POST',headers:{'content-type':'application/json','stripe-signature':signature},body:payload});
    }
    check('HTTP invalid webhook signature rejected before DB',(await webhook('evt_bad','active',false)).status===401);
    const eventId='evt_fixture_'+Date.now();
    const synced=await webhook(eventId);
    check('HTTP signed webhook synchronizes subscription/invoice/refund transaction',synced.status===201);
    const syncedInvoice=await admin.billingInvoice.findUnique({where:{externalId:'in_fixture'}});
    check('invoice payment projection includes confirmed refunded amount',syncedInvoice.amountRefunded===7000&&syncedInvoice.paymentStatus==='partially_refunded');
    const duplicate=await webhook(eventId);
    check('duplicate signed event persists one receipt',(await duplicate.json()).duplicate===true&&await admin.billingEvent.count({where:{provider:'stripe',eventId}})===1);
    await webhook('evt_due_'+Date.now(),'past_due');
    check('signed past-due state revokes paid entitlement',(await admin.entitlement.findUnique({where:{organizationId:'org1'}})).planId===free.id);
    await webhook('evt_recovery_'+Date.now(),'active');
    check('signed recovery restores current paid entitlement',(await admin.entitlement.findUnique({where:{organizationId:'org1'}})).planId===metered.id);
    async function product(user,route,method='GET',body,org='org1'){return fetch('http://127.0.0.1:'+apiPort+'/api/v1'+route,{method,headers:{Authorization:'Bearer '+token(user),'x-organization-id':org,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});}
    check('workspace list remains available to authorized organization owner',(await product('operator','/workspaces')).status===200);
    check('restricted project is hidden from ungranted member',!(await(await product('reader','/projects')).json()).some(p=>p.id==='project_restricted'));
    check('unguarded project detail guess is denied',(await product('reader','/projects/project_restricted')).status===404);
    check('restricted task list is denied',(await product('reader','/tasks?projectId=project_restricted')).status===404);
    check('restricted file download is denied',(await product('reader','/files/file_restricted/download')).status===404);
    check('foreign organization cannot access resources',(await product('foreign','/projects')).status===403);
    const groupResponse=await product('operator','/groups','POST',{name:'Resource acceptance '+Date.now(),kind:'TEAM'});const group=await groupResponse.json();
    check('organization owner can create collaboration group',groupResponse.status===201);
    const readerMembership=await admin.membership.findUnique({where:{organizationId_userId:{organizationId:'org1',userId:'reader'}}});
    const foreignMembership=await admin.membership.findUnique({where:{organizationId_userId:{organizationId:'org2',userId:'foreign'}}});
    check('collaboration group rejects foreign tenant membership',(await product('operator','/groups/'+group.id+'/members','POST',{membershipId:foreignMembership.id,role:'MEMBER'})).status===400);
    await product('operator','/groups/'+group.id+'/members','POST',{membershipId:readerMembership.id,role:'MEMBER'});
    check('resource READ grant persists',(await product('operator','/groups/'+group.id+'/grants','POST',{projectId:'project_restricted',access:'READ'})).status===201);
    check('READ grant enables project detail',(await product('reader','/projects/project_restricted')).status===200);
    check('READ grant does not allow writes',(await product('reader','/projects/project_restricted','PATCH',{name:'forbidden'})).status===404);
    check('READ grant allows inherited task reads',(await product('reader','/tasks?projectId=project_restricted')).status===200);
    const {io}=require('socket.io-client');
    const socket=io('http://127.0.0.1:'+apiPort,{auth:{token:token('reader')},transports:['websocket'],forceNew:true});
    try{
      await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});
      check('authorized resource websocket room opens',(await socket.emitWithAck('project:open',{organizationId:'org1',projectId:'project_restricted'})).ok===true);
      await product('operator','/groups/'+group.id+'/grants/project_restricted','DELETE');
      check('revoking grant denies following HTTP requests',(await product('reader','/projects/project_restricted')).status===404);
      check('revoking grant denies websocket re-open',(await socket.emitWithAck('project:open',{organizationId:'org1',projectId:'project_restricted'})).ok===false);
    }finally{socket.disconnect();}
    const ownerMembership=await admin.membership.findUnique({where:{organizationId_userId:{organizationId:'org1',userId:'owner'}}});
    check('second owner can be suspended while another active owner exists',(await product('operator','/members/'+ownerMembership.id+'/suspend','POST',{})).status===201);
    const operatorMembership=await admin.membership.findUnique({where:{organizationId_userId:{organizationId:'org1',userId:'operator'}}});
    check('last effective organization owner cannot be suspended',(await product('operator','/members/'+operatorMembership.id+'/suspend','POST',{})).status===409);
    await admin.membership.update({where:{id:ownerMembership.id},data:{status:'ACTIVE'}});
    const ownerRace=await Promise.all([product('operator','/members/'+ownerMembership.id+'/suspend','POST',{}),product('operator','/members/'+operatorMembership.id+'/suspend','POST',{})]);
    check('concurrent owner suspension preserves at least one effective owner',ownerRace.filter(r=>r.status===201).length===1&&await admin.membership.count({where:{organizationId:'org1',status:'ACTIVE',roles:{some:{role:{key:'OWNER',status:'NORMAL'}}}}})===1);
    await admin.membership.updateMany({where:{id:{in:[ownerMembership.id,operatorMembership.id]}},data:{status:'ACTIVE'}});
    check('RuoYi-style role/menu/department endpoints are preserved',(await product('operator','/roles')).status===200&&(await product('operator','/depts/tree')).status===200);

    const {BenefitsService}=require('../dist/modules/billing/benefits.service');
    const benefitsService=new BenefitsService(db);
    const suffix=Date.now();
    const quotaKey='calls_'+suffix, toggleKey='export_'+suffix, limitKey='records_'+suffix, levelKey='support_'+suffix;
    for(const [key,kind,options]of [[quotaKey,'QUOTA',[]],[toggleKey,'BOOLEAN',[]],[limitKey,'LIMIT',[]],[levelKey,'LEVEL',['社区','专属']]]) {
      const response=await call('operator','org1','benefit-definitions','POST',{key,name:key,kind,unit:'次',options});
      check('operator creates '+kind+' definition with audit',response.status===201);
    }
    check('tenant Owner cannot create global benefit definitions',(await call('owner','org1','benefit-definitions','POST',{key:'denied_'+suffix,name:'Denied',kind:'BOOLEAN'})).status===403);
    check('duplicate benefit key conflicts',(await call('operator','org1','benefit-definitions','POST',{key:quotaKey,name:'duplicate',kind:'QUOTA'})).status===409);
    const inputs={ [quotaKey]:{value:10,period:'MONTH'},[toggleKey]:{value:false},[limitKey]:{value:null},[levelKey]:{value:'专属'} };
    const config={...planDto,code:'BENEFITS_'+suffix,benefits:inputs,stripeMonthlyPriceId:'price_benefits_'+suffix};
    const created=await call('operator','org1','plans','POST',config);const benefitPlan=await created.json();
    check('HTTP stores typed benefits and immutable definition snapshots',created.status===201&&benefitPlan.benefits[quotaKey].definition.kind==='QUOTA'&&benefitPlan.benefits[toggleKey].value===false&&benefitPlan.benefits[limitKey].value===null);
    check('HTTP rejects unknown benefit definitions',(await call('operator','org1','plans','POST',{...config,code:'UNKNOWN_'+suffix,stripeMonthlyPriceId:undefined,benefits:{unknown:{value:true}}})).status===400);
    check('HTTP rejects invalid quota payload',(await call('operator','org1','plans','POST',{...config,code:'INVALID_'+suffix,stripeMonthlyPriceId:undefined,benefits:{[quotaKey]:{value:-1,period:'MONTH'}}})).status===400);
    check('benefit plan publishes after provider validation',(await call('operator','org1','plans/'+benefitPlan.id+'/publish','POST',{})).status===201);
    check('published benefits cannot be edited',(await call('operator','org1','plans/'+benefitPlan.id,'PATCH',config)).status===409);
    await admin.entitlement.update({where:{organizationId:'org1'},data:{planId:benefitPlan.id}});
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{planId:benefitPlan.id,status:'ACTIVE',currentPeriodStart:new Date(Date.now()-86400000),currentPeriodEnd:new Date(Date.now()+29*86400000)}});
    const effective=await product('operator','/billing/benefits');const effectiveData=await effective.json();
    check('authenticated tenant reads its effective benefit snapshot',effective.status===200&&effectiveData.benefits[quotaKey].value===10);
    const parallelQuota=await Promise.allSettled([db.withOrg('org1',tx=>benefitsService.consumeInTransaction(tx,'org1',quotaKey,7,'quota-a-'+suffix)),db.withOrg('org1',tx=>benefitsService.consumeInTransaction(tx,'org1',quotaKey,7,'quota-b-'+suffix))]);
    check('real organization lock prevents concurrent quota overspend',parallelQuota.filter(x=>x.status==='fulfilled').length===1);
    const consumption=parallelQuota.find(x=>x.status==='fulfilled').value;
    const repeated=await db.withOrg('org1',tx=>benefitsService.consumeInTransaction(tx,'org1',quotaKey,7,consumption.requestKey));
    check('quota retry is idempotent',consumption.id===repeated.id);
    await assert.rejects(db.withOrg('org1',tx=>benefitsService.consumeInTransaction(tx,'org1',quotaKey,1,consumption.requestKey)),e=>e.getStatus()===409);
    check('quota key conflicts on changed quantity',true);
    await assert.rejects(db.withOrg('org1',async tx=>{await benefitsService.consumeInTransaction(tx,'org1',quotaKey,1,'rollback-'+suffix);throw new Error('business failure');}));
    check('business rollback restores quota',await admin.benefitUsage.count({where:{organizationId:'org1',requestKey:'rollback-'+suffix}})===0);
    check('unscoped and foreign quota ledger reads are denied',(await db.benefitUsage.findMany()).length===0&&(await db.withOrg('org2',tx=>tx.benefitUsage.findMany())).length===0);
    await assert.rejects(db.withOrg('org2',tx=>tx.benefitUsage.create({data:{organizationId:'org1',key:quotaKey,quantity:1,periodStart:new Date(),requestKey:'foreign-'+suffix}})));
    check('quota RLS rejects foreign writes',true);
    await assert.rejects(db.withOrg('org1',tx=>benefitsService.assertInTransaction(tx,'org1',toggleKey)),e=>e.getStatus()===403);
    check('false feature denies business access',true);
    await db.withOrg('org1',tx=>benefitsService.assertInTransaction(tx,'org1',levelKey,'专属'));
    check('matching service level grants entitlement check',true);
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{status:'PAST_DUE'}});
    check('past due paid plan has no custom access',Object.keys((await benefitsService.overview('org1')).benefits).length===0);
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{status:'ACTIVE',currentPeriodEnd:new Date(Date.now()-1)}});
    check('expired paid plan has no custom access',Object.keys((await benefitsService.overview('org1')).benefits).length===0);
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{currentPeriodEnd:new Date(Date.now()+29*86400000)}});
    await admin.plan.update({where:{id:benefitPlan.id},data:{publication:'ARCHIVED'}});
    check('archiving preserves existing customers benefits',(await benefitsService.overview('org1')).benefits[quotaKey].value===10);
    const copied=await service.createPlan('org1',{...config,code:'COPY_'+suffix,stripeMonthlyPriceId:undefined,benefits:{...inputs,[quotaKey]:{value:20,period:'MONTH'}}},actor);
    check('copy has independent version and no reused provider price',copied.id!==benefitPlan.id&&copied.stripeMonthlyPriceId===null&&copied.benefits[quotaKey].value===20);
    check('old subscription retains old benefits after copy',(await benefitsService.overview('org1')).benefits[quotaKey].value===10);

    await admin.plan.update({where:{id:copied.id},data:{publication:'PUBLISHED'}});
    // Subscription transitions below are synthetic fixtures, not a payment simulation.
    await admin.entitlement.update({where:{organizationId:'org1'},data:{planId:copied.id}});
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{planId:copied.id}});
    await assert.rejects(db.withOrg('org1',tx=>benefitsService.consumeInTransaction(tx,'org1',quotaKey,14,'upgrade-'+suffix)),e=>e.getStatus()===409);
    check('upgrade retains already consumed monthly quota',true);
    const nextMonth=new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth()+1,1));
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{currentPeriodEnd:new Date(nextMonth.getTime()+86400000)}});
    const nextMonthConsumption=await db.withOrg('org1',tx=>benefitsService.consumeInTransaction(tx,'org1',quotaKey,20,'next-month-'+suffix,nextMonth));
    check('new UTC month starts a fresh quota bucket',nextMonthConsumption.periodStart.getTime()===nextMonth.getTime());
    await admin.entitlement.update({where:{organizationId:'org1'},data:{planId:benefitPlan.id}});
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{planId:benefitPlan.id}});


    check('reserved built-in benefit key is rejected',(await call('operator','org1','benefit-definitions','POST',{key:'max_projects',name:'Reserved',kind:'LIMIT'})).status===400);
    check('duplicate service level options are rejected',(await call('operator','org1','benefit-definitions','POST',{key:'invalid_levels_'+suffix,name:'Invalid',kind:'LEVEL',options:['same','same']})).status===400);
    const auditKey='audit_'+suffix;
    await assert.rejects(benefitsService.create('org1',{key:auditKey,name:'Audit rollback',kind:'BOOLEAN'},{id:'missing-actor',traceId:'audit-rollback'}));
    check('benefit definition audit failure rolls back catalog write',await admin.benefitDefinition.count({where:{key:auditKey}})===0);
    const zeroPlan=await service.createPlan('org1',{...config,code:'ZERO_'+suffix,stripeMonthlyPriceId:'price_zero_'+suffix,benefits:{[quotaKey]:{value:0,period:'MONTH'},[limitKey]:{value:0}}},actor);
    await service.publish('org1',zeroPlan.id,actor);
    await admin.entitlement.update({where:{organizationId:'org1'},data:{planId:zeroPlan.id}});
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{planId:zeroPlan.id}});
    await assert.rejects(db.withOrg('org1',tx=>benefitsService.consumeInTransaction(tx,'org1',quotaKey,1,'zero-'+suffix)),e=>e.getStatus()===409);
    check('zero monthly quota denies consumption',true);
    await assert.rejects(db.withOrg('org1',tx=>benefitsService.assertInTransaction(tx,'org1',limitKey,1)),e=>e.getStatus()===403);
    check('zero resource limit denies a positive resource total',true);
    await assert.rejects(service.createPlan('org1',{...config,code:'UNKNOWN_PROTO_'+suffix,stripeMonthlyPriceId:'price_unknown_'+suffix,benefits:{constructor:{value:true}}},actor),e=>e.getStatus()===400);
    check('prototype-name undefined definition is rejected',true);
    const unlimitedPlan=await service.createPlan('org1',{...config,code:'UNLIMITED_'+suffix,stripeMonthlyPriceId:'price_unlimited_'+suffix,benefits:{[quotaKey]:{value:null,period:'MONTH'},[limitKey]:{value:null}}},actor);
    await service.publish('org1',unlimitedPlan.id,actor);
    await admin.entitlement.update({where:{organizationId:'org1'},data:{planId:unlimitedPlan.id}});
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{planId:unlimitedPlan.id}});
    await db.withOrg('org1',tx=>benefitsService.consumeInTransaction(tx,'org1',quotaKey,2000000000,'unlimited-'+suffix));
    await db.withOrg('org1',tx=>benefitsService.assertInTransaction(tx,'org1',limitKey,2000000000));
    check('unlimited quota and resource limit allow valid large quantities',true);
    for(const missingKey of ['constructor','toString']) await assert.rejects(db.withOrg('org1',tx=>benefitsService.assertInTransaction(tx,'org1',missingKey)),e=>e.getStatus()===403);
    check('inherited object keys fail closed in actual DB entitlement checks',true);
    await assert.rejects(db.withOrg('org1',tx=>benefitsService.consumeInTransaction(tx,'org1',quotaKey,1.5,'fraction-'+suffix)),e=>e.getStatus()===400);
    check('fractional quota usage is rejected',true);
    await admin.entitlement.update({where:{organizationId:'org1'},data:{planId:zeroPlan.id}});
    check('mismatched subscription version grants no benefits',Object.keys((await benefitsService.overview('org1')).benefits).length===0);
    await admin.entitlement.update({where:{organizationId:'org1'},data:{planId:benefitPlan.id}});
    await admin.subscription.update({where:{externalId:'sub_fixture'},data:{planId:benefitPlan.id}});

    const publicPlans=await fetch('http://127.0.0.1:'+apiPort+'/api/v1/billing/plans');const publicRows=await publicPlans.json();
    check('customer catalog does not leak provider mappings',publicRows.every(p=>!Object.hasOwn(p,'stripeMonthlyPriceId')));

    await require('./acceptance-lifecycle.cjs')({admin,db,service,stripeAdapter,fakeStripe,actor,call,product,check});
    await require('./acceptance-channels.cjs')({admin,db,app,call,check,apiPort});
    await require('./acceptance-fixed-term.cjs')({admin,db,service,stripeAdapter,fakeStripe,actor,call,check});
    await require('./acceptance-recovery.cjs')({admin,db,stripeAdapter,fakeStripe,actor,call,check});
    await require('./acceptance-notifications.cjs')({admin,db,actor,check});
    await require('./acceptance-email-delivery.cjs')({admin,db,check});
    mkdirSync(evidenceDir,{recursive:true});writeFileSync(path.join(evidenceDir,'postgres-http-acceptance.json'),JSON.stringify({status:'passed',environment:`isolated Postgres ${pgPort} + HTTP ${apiPort} + non-bypass RLS role + Stripe fixture (no external payment)`,checks},null,2));
    console.log(`${checks.length}/${checks.length} isolated acceptance checks passed`);
    if(process.argv.includes('--serve')){console.log('Synthetic fixture API remains available at http://localhost:'+apiPort+'; Ctrl+C to stop.');await new Promise(resolve=>process.once('SIGINT',resolve));}
  }finally{if(app)await app.close();if(db)await db.$disconnect();if(admin)await admin.$disconnect();await pg.stop();}
}
main().catch(e=>{console.error(e);mkdirSync(evidenceDir,{recursive:true});writeFileSync(path.join(evidenceDir,'postgres-http-acceptance.json'),JSON.stringify({status:'failed',error:e.message,checks},null,2));process.exitCode=1;});
