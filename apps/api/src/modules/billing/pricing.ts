import { BadRequestException } from '@nestjs/common';
export interface MeterConfig { key: string; source: 'message' | 'server'; priceId: string; eventName: string; unitAmount: number; }
export function metersOf(plan: any): MeterConfig[] {
  const configured = Array.isArray(plan.meters) ? plan.meters : [];
  return configured.length ? configured : plan.stripeMeteredPriceId ? [{ key: 'usage', source: 'server', priceId: plan.stripeMeteredPriceId, eventName: plan.meterEventName, unitAmount: plan.usageUnitAmount }] : [];
}
export function validatePricing(dto: any, publishing = false) {
  if(dto.trialDays!==undefined&&(!Number.isInteger(dto.trialDays)||dto.trialDays<0||dto.trialDays>30)||dto.seatBased!==undefined&&typeof dto.seatBased!=='boolean'||dto.pricingMode!==undefined&&!['FIXED','MIXED','METERED'].includes(dto.pricingMode)||dto.meters===null)throw new BadRequestException('计费配置类型或范围无效');
  const purchase=dto.purchaseMode??'RECURRING';
  if(!['RECURRING','FIXED_TERM'].includes(purchase)||dto.termDays!==undefined&&(!Number.isInteger(dto.termDays)||dto.termDays<1||dto.termDays>1095)||dto.termMinor!==undefined&&(!Number.isInteger(dto.termMinor)||dto.termMinor<0||dto.termMinor>100000000))throw new BadRequestException('购买方式或固定期限无效，不支持永久买断');
  if(purchase==='FIXED_TERM'){
    if((dto.pricingMode??'FIXED')!=='FIXED'||dto.trialDays||dto.stripeMonthlyPriceId||dto.stripeYearlyPriceId||dto.stripeMeteredPriceId||dto.meters?.length||!Number.isInteger(dto.termDays)||!Number.isInteger(dto.termMinor)||dto.termMinor<1||(publishing&&!dto.stripeTermPriceId&&dto.currency!=='cny'))throw new BadRequestException('固定期限须配置正数天数、一次性价格，不能混用周期价格、试用或按量');
  }else if(dto.stripeTermPriceId)throw new BadRequestException('周期订阅不能配置固定期限Price');
  const mode = dto.pricingMode ?? 'FIXED';
  const meters = dto.meters ?? [];
  if (!Array.isArray(meters) || meters.length > 8) throw new BadRequestException('最多配置8个计费维度');
  const keys=new Set(), prices=new Set(), events=new Set();let messages=0;
  for(const m of meters) {
    if (!m || Object.keys(m).some(k=>!['key','source','priceId','eventName','unitAmount'].includes(k)) || typeof m.key!=='string' || !/^[a-z][a-z0-9_]{1,59}$/.test(m.key) || !['message','server'].includes(m.source) || (typeof m.priceId!=='string'||(m.priceId?!/^price_\w+$/.test(m.priceId):publishing)) || typeof m.eventName!=='string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(m.eventName) || !Number.isSafeInteger(m.unitAmount) || m.unitAmount<1 || m.unitAmount>100000000 || keys.has(m.key) || (m.priceId&&prices.has(m.priceId)) || events.has(m.eventName)) throw new BadRequestException('计费维度参数无效或重复');
    keys.add(m.key);prices.add(m.priceId);events.add(m.eventName);if(m.source==='message')messages++;
  }
  if(messages>1 || (meters.length && dto.stripeMeteredPriceId)) throw new BadRequestException('消息来源只能绑定一个维度，多维与旧按量映射不能同时配置');
  if(mode==='FIXED' && meters.length || mode==='MIXED' && !metersOf(dto).length || mode==='METERED' && (!meters.length || dto.stripeMonthlyPriceId || dto.stripeYearlyPriceId || dto.seatBased)) throw new BadRequestException('计价模式与价格映射不一致');
  if(meters.length && dto.stripeYearlyPriceId) throw new BadRequestException('多维用量首版仅支持月付');
}
