/* Real Sandbox only. Persistent phase state; never fabricate provider callbacks or reconcile before webhook checks. */
const fs=require('node:fs');
const {ConfigService}=require('@nestjs/config');
const {PrismaService}=require('../dist/prisma/prisma.service');
const {PayPalBillingService}=require('../dist/modules/billing/paypal.service');
const file='/config/paypal-lifecycle-20261026.private.json';
async function main(){
 if(process.env.PAYPAL_ENV!=='sandbox'||process.env.ALLOW_LIVE_BILLING==='true')throw Error('Sandbox configuration required');
 const stage=process.argv[2]||'inspect',db=new PrismaService();
 const paypal=new PayPalBillingService(new ConfigService(process.env),db,{},{});
 try{
  let state=fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):null;
  if(!state){
   const orgs=await db.withBillingMaintenance(tx=>tx.organization.findMany({where:{paypalSubscriptionId:{not:null}},select:{id:true,name:true,paypalSubscriptionId:true}}));
   const org=orgs.find(x=>x.name==='PayPal沙箱客户');if(!org)throw Error('Named sandbox organization not found');
   const remote=await paypal.request('/v1/billing/subscriptions/'+encodeURIComponent(org.paypalSubscriptionId));
   if(remote.status!=='ACTIVE')throw Error('Expected original active subscription');
   state={orgId:org.id,subscriptionId:org.paypalSubscriptionId,baselineAt:new Date().toISOString(),checks:[],actions:{}};
  }
  const save=()=>fs.writeFileSync(file,JSON.stringify(state,null,2),{mode:0o600});
  if(['suspend','activate','cancel'].includes(stage)){
   const expected={suspend:'SUSPENDED',activate:'ACTIVE',cancel:'CANCELLED'}[stage];
   const remote=await paypal.request('/v1/billing/subscriptions/'+encodeURIComponent(state.subscriptionId));
   if(!state.actions[stage]){state.actions[stage]={startedAt:new Date().toISOString(),previous:remote.status};save();}
   if(remote.status!==expected){
    if(stage==='activate'&&remote.status!=='SUSPENDED'||stage==='suspend'&&remote.status!=='ACTIVE'||stage==='cancel'&&remote.status!=='ACTIVE')throw Error('Unexpected phase status');
    await paypal.request('/v1/billing/subscriptions/'+encodeURIComponent(state.subscriptionId)+'/'+stage,'POST',{reason:'Authorized billing Sandbox lifecycle acceptance'});
   }
  }
  const remote=await paypal.request('/v1/billing/subscriptions/'+encodeURIComponent(state.subscriptionId));
  const local=await db.withOrg(state.orgId,async tx=>({subscription:await tx.subscription.findUnique({where:{externalId:state.subscriptionId}}),organization:await tx.organization.findUnique({where:{id:state.orgId},select:{plan:{select:{code:true}}}}),events:await tx.billingEvent.findMany({where:{organizationId:state.orgId,provider:'paypal',createdAt:{gte:new Date(state.baselineAt)}},select:{eventId:true,type:true,processed:true}})}));
  state.lastRead={stage,remoteStatus:remote.status,localStatus:local.subscription?.status,planCode:local.organization?.plan?.code,events:local.events};save();
  console.log(JSON.stringify({subscriptionId:state.subscriptionId,orgId:state.orgId,...state.lastRead}));
 }finally{await db.$disconnect();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
