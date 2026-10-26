import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class PlanConfigDto {
  @IsOptional() @IsIn(['RECURRING','FIXED_TERM']) purchaseMode?: string;
  @IsOptional() @IsInt() @Min(1) @Max(1095) termDays?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100000000) termMinor?: number;
  @IsOptional() @IsString() @Matches(/^price_\w+$/) stripeTermPriceId?: string;
  @IsOptional() @IsInt() @Min(0) @Max(30) trialDays?: number;
  @IsOptional() @IsBoolean() seatBased?: boolean;
  @IsOptional() @IsIn(['FIXED','MIXED','METERED']) pricingMode?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(8) meters?: import('../pricing').MeterConfig[];
  @IsString() @Matches(/^[A-Z][A-Z0-9_-]{1,39}$/) code: string;
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsInt() @Min(0) @Max(100000000) monthlyMinor: number;
  @IsInt() @Min(0) @Max(100000000) yearlyMinor: number;
  @IsIn(['usd', 'cny', 'eur']) currency: string;
  @IsInt() @Min(1) @Max(1000000) seatsIncluded: number;
  @IsInt() @Min(0) @Max(2000000000) aiCredits: number;
  @IsInt() @Min(1) @Max(1000000) maxProjects: number;
  @IsInt() @Min(0) @Max(1000000) storageGb: number;
  @IsObject() features: Record<string, boolean>;
  @IsOptional() @IsObject() benefits?: Record<string, { value: boolean | number | string | null; period?: 'MONTH' }>;
  @IsOptional() @IsString() @Matches(/^price_\w+$/) stripeMonthlyPriceId?: string;
  @IsOptional() @IsString() @Matches(/^price_\w+$/) stripeYearlyPriceId?: string;
  @IsOptional() @IsString() @Matches(/^price_\w+$/) stripeMeteredPriceId?: string;
  @IsOptional() @IsString() @Matches(/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/) meterEventName?: string;
  @IsInt() @Min(0) @Max(100000000) usageUnitAmount: number;
}

export class BenefitDefinitionDto {
  @IsString() @Matches(/^[a-z][a-z0-9_]{1,59}$/) key: string;
  @IsString() @MinLength(1) @MaxLength(80) name: string;
  @IsIn(['BOOLEAN', 'LIMIT', 'QUOTA', 'LEVEL']) kind: string;
  @IsOptional() @IsString() @MaxLength(20) unit?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(40, { each: true }) options?: string[];
}
export class UsageDto {
  @IsString() @MinLength(8) @MaxLength(100) key: string;
  @IsInt() @Min(1) @Max(100000000) quantity: number;
  @IsISO8601() occurredAt: string;
}
export class RefundDto {
  @IsString() @MinLength(8) @MaxLength(100) key: string;
  @IsString() invoiceId: string;
  @IsInt() @Min(1) @Max(100000000) amount: number;
  @IsIn(['requested_by_customer', 'duplicate', 'fraudulent']) reason: 'requested_by_customer' | 'duplicate' | 'fraudulent';
}
export class CouponDto {
  @IsString() @MinLength(8) @MaxLength(100) key: string;
  @IsString() @Matches(/^[A-Z0-9-]{3,30}$/) code: string;
  @IsInt() @Min(1) @Max(100) percentOff: number;
  @IsInt() @Min(1) @Max(1000000) maxRedemptions: number;
  @IsISO8601() expiresAt: string;
}

export class BillingCheckoutDto {
  @IsOptional() @IsIn(['card','alipay','wechat_pay']) paymentMethod?: 'card'|'alipay'|'wechat_pay';
  @IsOptional() @IsInt() @Min(1) @Max(1000000) seats?: number;
  @IsString() planCode: string;
  @IsIn(['monthly', 'yearly', 'fixed_term']) interval: 'monthly' | 'yearly' | 'fixed_term';
}

export class ChangePreviewDto {
  @IsString() @MinLength(8) @MaxLength(100) key: string;
  @IsString() planCode: string;
  @IsIn(['monthly','yearly']) interval: 'monthly'|'yearly';
  @IsInt() @Min(1) @Max(1000000) seats: number;
  @IsIn(['now','period_end']) timing: 'now'|'period_end';
}
