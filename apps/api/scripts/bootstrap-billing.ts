import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { MENUS, ROLES } from '../prisma/foundation-data';
const { ProvisioningService } = require('../dist/modules/provisioning/provisioning.service');
const db=new PrismaClient({datasources:{db:{url:process.env.DATABASE_ADMIN_URL}},transactionOptions:{timeout:120000}});
async function main(){
 if(process.env.BILLING_BOOTSTRAP_CONFIRM!=='billing-platform-empty')throw Error('Explicit empty billing DB bootstrap confirmation required');
 const password=process.env.SANDBOX_ADMIN_PASSWORD,email=process.env.SANDBOX_ADMIN_EMAIL;
 if(!password||password.length<20||!email)throw Error('Independent admin email and strong password required');
 if(await db.organization.count()||await db.user.count())throw Error('Bootstrap refuses a nonempty database');
 const hash=await bcrypt.hash(password,12),provision=new ProvisioningService();
 await db.$transaction(async tx=>{
  await tx.menu.createMany({data:MENUS.map(m=>({...m,path:m.path??null,perms:m.perms??null,icon:m.icon??'#'})),skipDuplicates:true});
  for(const r of ROLES)await tx.role.create({data:{organizationId:null,name:r.name,key:r.key,sort:r.sort,dataScope:r.dataScope,status:'NORMAL',remark:r.remark,menus:{create:r.menuIds.map(menuId=>({menuId}))}}});
  const free=await tx.plan.create({data:{code:'FREE',name:'免费版',currency:'usd',priceMonthly:0,priceYearly:0,seatsIncluded:5,aiCredits:10000,maxProjects:3,storageGb:1,features:{audit:true}}});
  const admin=await tx.user.create({data:{email:email,name:'沙箱平台管理员',passwordHash:hash,emailVerifiedAt:new Date(),isPlatformAdmin:true}});
  for(const [slug,name] of [['billing-stripe-sandbox','Stripe沙箱客户'],['billing-paypal-sandbox','PayPal沙箱客户']]){
   const org=await tx.organization.create({data:{slug,name,planId:free.id}});
   const roles=await provision.cloneTemplateRoles(tx,org.id);const dept=await provision.createRootDept(tx,org.id,name,admin.id);
   const m=await tx.membership.create({data:{organizationId:org.id,userId:admin.id,deptId:dept.id,status:'ACTIVE'}});
   await tx.membershipRole.create({data:{membershipId:m.id,roleId:roles.get('OWNER')!}});
   await tx.entitlement.create({data:{organizationId:org.id,planId:free.id,seatsIncluded:5,aiCreditsTotal:10000,maxProjects:3,storageGb:1,features:{audit:true}}});
   await tx.workspace.create({data:{organizationId:org.id,name:'沙箱工作区'}});
  }
 });
 console.log('Independent billing foundation and two sandbox organizations initialized; no demo passwords or legacy data.');
}
main().finally(()=>db.$disconnect()).catch(e=>{console.error(e.message);process.exitCode=1;});
