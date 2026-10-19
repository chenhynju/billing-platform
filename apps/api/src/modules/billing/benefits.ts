import { BadRequestException } from '@nestjs/common';

export interface BenefitDefinition { key: string; name: string; kind: string; unit: string; options: unknown; }
export interface BenefitValue { definition: BenefitDefinition; value: boolean | number | string | null; period?: 'MONTH'; }
export type Benefits = Record<string, BenefitValue>;
export const reservedBenefits = new Set(['seats', 'seats_included', 'ai_credits', 'max_projects', 'storage_gb', 'audit']);
export function normalizeBenefits(input: unknown, definitions: BenefitDefinition[]): Benefits {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 100) throw new BadRequestException('权益必须为至多 100 项的对象');
  const output: Benefits = Object.create(null);
  for (const [key, raw] of Object.entries(input)) {
    const def = definitions.find(d => d.key === key);
    if (!def || !raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException(`未知或无效权益：${key}`);
    const item = raw as Record<string, unknown>;
    if (Object.keys(item).some(k => !['value', 'period'].includes(k))) throw new BadRequestException(`权益 ${key} 包含未知字段`);
    const value = item.value;
    const valid = def.kind === 'BOOLEAN' ? typeof value === 'boolean'
      : def.kind === 'LEVEL' ? typeof value === 'string' && Array.isArray(def.options) && def.options.includes(value)
      : value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 2000000000);
    if (!valid || (def.kind === 'QUOTA' ? item.period !== 'MONTH' : item.period !== undefined)) throw new BadRequestException(`权益 ${key} 的值或周期无效`);
    output[key] = { definition: { key: def.key, name: def.name, kind: def.kind, unit: def.unit, options: Array.isArray(def.options) ? [...def.options] : [] }, value: value as BenefitValue['value'], ...(def.kind === 'QUOTA' ? { period: 'MONTH' as const } : {}) };
  }
  return output;
}
export function monthStart(now: Date) { return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)); }
