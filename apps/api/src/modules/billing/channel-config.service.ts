import { BadRequestException, ConflictException, ForbiddenException, Injectable, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { compare } from 'bcryptjs';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { openChannel, sealChannel } from './channel-crypto';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import Stripe from 'stripe';

export const CHANNEL_FIELDS: Record<string,string[]> = {
  stripe: ['STRIPE_SECRET_KEY','STRIPE_WEBHOOK_SECRET','BILLING_CURRENCY','STRIPE_WALLET_METHODS'],
  paypal: ['PAYPAL_CLIENT_ID','PAYPAL_CLIENT_SECRET','PAYPAL_WEBHOOK_ID','PAYPAL_ENV','PAYPAL_CURRENCY','PAYPAL_PLAN_MAP'],
  wechat: ['WECHAT_APP_ID','WECHAT_MCH_ID','WECHAT_API_V3_KEY','WECHAT_SERIAL_NO','WECHAT_PRIVATE_KEY','WECHAT_PLATFORM_KEY_ID','WECHAT_PLATFORM_PUBLIC_KEY','WECHAT_ENABLED'],
  alipay: ['ALIPAY_APP_ID','ALIPAY_SELLER_ID','ALIPAY_PRIVATE_KEY','ALIPAY_PUBLIC_KEY','ALIPAY_ENV','ALIPAY_ENABLED'],
};
type Actor = { id:string; traceId:string; organizationId:string };
@Injectable()
export class ChannelConfigService implements OnModuleInit {
  private values:Record<string,string> = {};
  private loadedAt = 0;
  private failures = new Map<string,{count:number;until:number}>();
  constructor(private readonly config:ConfigService,private readonly prisma:PrismaService,private readonly audit:AuditService) {}
  private key() {
    const value=this.config.get<string>('PAYMENT_CONFIG_MASTER_KEY','');
    if(!/^[a-fA-F0-9]{64}$/.test(value))throw new ServiceUnavailableException('支付凭据保险库尚未初始化，请由运维设置独立的32字节主密钥');
    return Buffer.from(value,'hex');
  }
  private provider(p:string) { if(!Object.prototype.hasOwnProperty.call(CHANNEL_FIELDS,p))throw new BadRequestException('未知支付渠道');return p; }
  private async rows() { return this.prisma.$transaction(async tx=>{await tx.$executeRaw`SELECT set_config('app.channel_vault','on',true)`;return tx.$queryRaw<any[]>`SELECT DISTINCT ON (provider) provider,revision,ciphertext FROM bill_channel_secret ORDER BY provider,revision DESC`;}); }
  async onModuleInit(){await this.refresh();}
  @Cron('*/5 * * * * *')
  async refresh(){
    // Existing installations without a master key remain on their explicit legacy configuration.
    if(!this.config.get('PAYMENT_CONFIG_MASTER_KEY')){this.loadedAt=Date.now();return;}
    const rows=await this.rows(), next:Record<string,string>={};
    try{for(const r of rows)Object.assign(next,openChannel(r.ciphertext,this.key(),`${r.provider}:${r.revision}`));}
    catch{throw new ServiceUnavailableException('支付配置解密失败；保持停用，请检查主密钥');}
    this.values=next;this.loadedAt=Date.now();
  }
  get<T=string>(name:string,fallback?:T):T {
    if(CHANNEL_FIELDS && Object.values(CHANNEL_FIELDS).some(v=>v.includes(name)) && this.config.get('PAYMENT_CONFIG_MASTER_KEY') && Date.now()-this.loadedAt>15000)throw new ServiceUnavailableException('支付配置暂不可用，请稍后重试');
    return (Object.prototype.hasOwnProperty.call(this.values,name)?this.values[name]:(fallback===undefined?this.config.get(name):this.config.get(name,fallback))) as T;
  }
  async credentials(provider:string,revision?:number){
    this.provider(provider);
    const rows=await this.prisma.$transaction(async tx=>{await tx.$executeRaw`SELECT set_config('app.channel_vault','on',true)`;return revision?tx.$queryRaw<any[]>`SELECT revision,ciphertext FROM bill_channel_secret WHERE provider=${provider} AND revision=${revision}`:tx.$queryRaw<any[]>`SELECT revision,ciphertext FROM bill_channel_secret WHERE provider=${provider} ORDER BY revision DESC LIMIT 1`;});
    if(!rows.length)throw new ServiceUnavailableException('请先在支付渠道配置中保存该渠道');
    try{return {revision:rows[0].revision,values:openChannel(rows[0].ciphertext,this.key(),`${provider}:${rows[0].revision}`)};}catch{throw new ServiceUnavailableException('支付凭据不可用');}
  }
  async list(){
    const ready=!!this.config.get('PAYMENT_CONFIG_MASTER_KEY');
    const rows=ready?await this.rows():[];
    return {vaultReady:ready,channels:Object.entries(CHANNEL_FIELDS).map(([provider,fields])=>{const row=rows.find(r=>r.provider===provider);return {provider,revision:row?.revision??0,source:row?'vault':'environment',fields:fields.map(name=>({name,configured:!!this.get(name,'')}))};})};
  }
  private async reauthenticate(actor:Actor,password:string){
    const now=Date.now(), prior=this.failures.get(actor.id);
    if(prior&&prior.until>now&&prior.count>=5)throw new ForbiddenException('验证尝试过多，请一分钟后重试');
    const u=await this.prisma.withUser(actor.id,tx=>tx.user.findUnique({where:{id:actor.id},select:{passwordHash:true,isPlatformAdmin:true,status:true}}));
    const valid=typeof password==='string'&&password.length<=200&&u?.passwordHash&&u.isPlatformAdmin&&u.status==='NORMAL'&&await compare(password,u.passwordHash);
    if(!valid){this.failures.set(actor.id,{count:prior&&prior.until>now?prior.count+1:1,until:prior&&prior.until>now?prior.until:now+60000});throw new ForbiddenException('管理员密码验证失败');}
    this.failures.delete(actor.id);
  }
  private validate(provider:string,v:Record<string,string>){
    if(provider==='stripe'){
      if(!/^(sk|rk)_(test|live)_\S+$/.test(v.STRIPE_SECRET_KEY)||!/^whsec_\S+$/.test(v.STRIPE_WEBHOOK_SECRET))throw new BadRequestException('Stripe Key 或 Webhook Secret 格式无效');
      if(v.STRIPE_SECRET_KEY.includes('_live_')&&this.config.get('ALLOW_LIVE_BILLING')!=='true')throw new BadRequestException('当前部署仅允许测试密钥');
      if((v.STRIPE_WALLET_METHODS||'').split(',').filter(Boolean).some(x=>!['alipay','wechat_pay'].includes(x)))throw new BadRequestException('钱包仅支持 alipay,wechat_pay');
    }
    if(provider==='paypal'){
      if(!v.PAYPAL_CLIENT_ID||!v.PAYPAL_CLIENT_SECRET||!v.PAYPAL_WEBHOOK_ID||!['sandbox','live'].includes(v.PAYPAL_ENV))throw new BadRequestException('请补齐 PayPal 应用、Webhook 和环境');
      if(v.PAYPAL_ENV==='live'&&this.config.get('ALLOW_LIVE_BILLING')!=='true')throw new BadRequestException('当前部署禁止 PayPal Live');
      try{const map=JSON.parse(v.PAYPAL_PLAN_MAP||'{}');if(!map||Array.isArray(map)||typeof map!=='object'||Object.entries(map).some(([k,x]:[string,any])=>!k||!x||typeof x!=='object'||Object.entries(x).some(([period,id])=>!['monthly','yearly'].includes(period)||typeof id!=='string'||!/^P-[A-Z0-9]+$/.test(id))))throw 0;}catch{throw new BadRequestException('套餐映射格式：{"套餐CODE":{"monthly":"P-...","yearly":"P-..."}}');}
    }
    if(provider==='wechat'&&v.WECHAT_ENABLED==='true'){
      for(const k of CHANNEL_FIELDS.wechat.filter(k=>k!=='WECHAT_ENABLED'))if(!v[k])throw new BadRequestException('请补齐微信支付参数');
      if(Buffer.byteLength(v.WECHAT_API_V3_KEY)!==32)throw new BadRequestException('APIv3 密钥必须为32字节');
    }
    if(provider==='alipay'&&v.ALIPAY_ENABLED==='true'&&CHANNEL_FIELDS.alipay.some(k=>!v[k]))throw new BadRequestException('请补齐支付宝参数');
    if(provider==='alipay'&&v.ALIPAY_ENV&&!['sandbox','live'].includes(v.ALIPAY_ENV))throw new BadRequestException('支付宝环境须为 sandbox 或 live');
    for(const prefix of ['WECHAT','ALIPAY']){
      if(v[`${prefix}_ENABLED`]&&!['true','false'].includes(v[`${prefix}_ENABLED`]))throw new BadRequestException('渠道启用状态须为 true 或 false');
      if(v[`${prefix}_ENABLED`]==='true')try{
        const privateKey=createPrivateKey(v[`${prefix}_PRIVATE_KEY`]);
        const publicKey=createPublicKey(v[prefix==='WECHAT'?'WECHAT_PLATFORM_PUBLIC_KEY':'ALIPAY_PUBLIC_KEY']);
        if(privateKey.asymmetricKeyType!=='rsa'||publicKey.asymmetricKeyType!=='rsa'||(privateKey.asymmetricKeyDetails?.modulusLength??0)<2048||(publicKey.asymmetricKeyDetails?.modulusLength??0)<2048)throw 0;
      }catch{throw new BadRequestException('支付私钥和渠道公钥须为有效的 RSA 2048 位及以上 PEM');}
    }
    for(const k of ['BILLING_CURRENCY','PAYPAL_CURRENCY'])if(v[k]&&!/^[A-Za-z]{3}$/.test(v[k]))throw new BadRequestException('币种应为三个英文字母');
  }
  async save(provider:string,values:Record<string,string>,revision:number,password:string,actor:Actor){
    this.provider(provider);this.key();await this.reauthenticate(actor,password);
    if(!values||Array.isArray(values)||typeof values!=='object'||Object.entries(values).some(([k,v])=>!CHANNEL_FIELDS[provider].includes(k)||typeof v!=='string'||v.length>20000))throw new BadRequestException('支付参数无效');
    const oldStripeKey=this.get<string>('STRIPE_SECRET_KEY','');
    let stripeRotationVerified=false;
    if(provider==='stripe'&&values.STRIPE_SECRET_KEY&&oldStripeKey&&values.STRIPE_SECRET_KEY!==oldStripeKey){
      if(values.STRIPE_SECRET_KEY.includes('_live_')!==oldStripeKey.includes('_live_'))throw new ConflictException('不能原地切换 Stripe Test/Live，请使用独立部署');
      try{
        const options={timeout:10000,maxNetworkRetries:0};
        const [oldAccount,newAccount]=await Promise.all([new Stripe(oldStripeKey,options).accounts.retrieve(),new Stripe(values.STRIPE_SECRET_KEY,options).accounts.retrieve()]);
        stripeRotationVerified=oldAccount.id===newAccount.id;
      }catch{throw new BadRequestException('密钥轮换须先通过新旧 Key 的账户只读核验；请检查 Key 和 Accounts 读取权限');}
      if(!stripeRotationVerified)throw new ConflictException('新 Stripe Key 属于另一商户，禁止直接切换');
    }
    await this.prisma.withOrg(actor.organizationId,async tx=>{
      await tx.$executeRaw`SELECT set_config('app.channel_vault','on',true)`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`channel:${provider}`}))`;
      const rows=await tx.$queryRaw<any[]>`SELECT revision,ciphertext FROM bill_channel_secret WHERE provider=${provider} ORDER BY revision DESC LIMIT 1`;
      const old=rows[0], current=old?openChannel(old.ciphertext,this.key(),`${provider}:${old.revision}`):Object.fromEntries(CHANNEL_FIELDS[provider].map(k=>[k,this.config.get<string>(k,'')]));
      if(!Number.isInteger(revision)||revision!==(old?.revision??0))throw new ConflictException('配置已更新，请刷新后重试');
      const next={...current,...values};this.validate(provider,next);
      // Changing an account with historical payments needs a separate account migration.
      const identity=provider==='paypal'?'PAYPAL_CLIENT_ID':provider==='wechat'?'WECHAT_MCH_ID':provider==='alipay'?'ALIPAY_APP_ID':null;
      if(identity&&current[identity]&&next[identity]!==current[identity])throw new ConflictException('已有商户标识不可直接更换，请先完成商户迁移');
      if(provider==='stripe'&&current.STRIPE_SECRET_KEY&&next.STRIPE_SECRET_KEY!==current.STRIPE_SECRET_KEY&&(!stripeRotationVerified||current.STRIPE_SECRET_KEY!==oldStripeKey))throw new ConflictException('密钥轮换核验已过期，请刷新重试');
      if(provider==='paypal'&&current.PAYPAL_ENV&&next.PAYPAL_ENV!==current.PAYPAL_ENV)throw new ConflictException('不可原地切换已有渠道环境，请使用独立生产部署');
      if(provider==='alipay'&&current.ALIPAY_ENV&&next.ALIPAY_ENV!==current.ALIPAY_ENV)throw new ConflictException('不可原地切换支付宝 Sandbox/Live，请使用独立部署');
      const n=(old?.revision??0)+1,ciphertext=sealChannel(next,this.key(),`${provider}:${n}`);
      await tx.$executeRaw`INSERT INTO bill_channel_secret(provider,revision,ciphertext) VALUES(${provider},${n},${ciphertext})`;
      await this.audit.record(tx,{...actor,actorId:actor.id,title:'支付渠道参数更新',action:'billing:channel_save',resourceType:'PaymentChannel',resourceId:provider,traceId:actor.traceId,before:{revision:old?.revision??0},after:{revision:n,changedFields:Object.keys(values)},mandatory:true});
    });
    await this.refresh();return {saved:true};
  }
  async secret(provider:string,field:string,password:string,actor:Actor){
    this.provider(provider);if(!CHANNEL_FIELDS[provider].includes(field))throw new BadRequestException('未知字段');
    await this.reauthenticate(actor,password);
    await this.prisma.withOrg(actor.organizationId,tx=>this.audit.record(tx,{organizationId:actor.organizationId,actorId:actor.id,title:'访问支付参数',action:'billing:channel_secret_access',resourceType:'PaymentChannel',resourceId:provider,traceId:actor.traceId,after:{field},mandatory:true}));
    return {value:this.get<string>(field,'')};
  }
}
