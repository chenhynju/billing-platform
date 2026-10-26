import { ChannelConfigService } from './channel-config.service';
import { Optional } from '@nestjs/common';
import { BillingRecoveryService } from './billing-recovery.service';
import { BadRequestException, Body, Controller, Get, Post, Req, ServiceUnavailableException, UnauthorizedException, UseGuards, type RawBodyRequest } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import Stripe from 'stripe';
import { IsIn, IsString, IsOptional, IsInt, Min, Max } from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service';
import { OrgContextGuard } from '../../common/guards/org-context.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { RequirePermissions } from '../../common/decorators/permissions.decorator';
import { CurrentOrg, OrgContext } from '../../common/decorators/current-org.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { StripeBillingService } from './stripe.service';

class CheckoutDto {
  @IsOptional() @IsIn(['card','alipay','wechat_pay']) paymentMethod?: 'card'|'alipay'|'wechat_pay';
  @IsOptional() @IsInt() @Min(1) @Max(1000000) seats?: number;
  @IsString() planCode: string;
  @IsIn(['monthly', 'yearly', 'fixed_term']) interval: 'monthly' | 'yearly' | 'fixed_term';
}

@Controller('billing/stripe')
export class StripeController {
  private setting<T=any>(name:string,fallback?:T):T { return this.channelConfig ? this.channelConfig.get<T>(name,fallback) : (fallback===undefined?this.config.get<T>(name):this.config.get<T>(name,fallback)) as T; }
  constructor(private readonly config: ConfigService, private readonly prisma: PrismaService, private readonly billing: StripeBillingService, private readonly recovery?: BillingRecoveryService, @Optional() private readonly channelConfig?: ChannelConfigService) {}

  @Get('configuration')
  @UseGuards(OrgContextGuard, PermissionsGuard)
  @RequirePermissions('billing:view')
  configuration() { return this.billing.configuration(); }

  @Post('checkout')
  @UseGuards(OrgContextGuard, PermissionsGuard)
  @RequirePermissions('billing:change')
  checkout(@Body() dto: CheckoutDto, @CurrentOrg() org: OrgContext, @Req() req: Request) {
    return this.billing.checkout(org.organizationId, dto.planCode, dto.interval, dto.seats ?? 1, {id:(req as any).user.id,traceId:req.traceId},dto.paymentMethod);
  }

  @Post('portal')
  @UseGuards(OrgContextGuard, PermissionsGuard)
  @RequirePermissions('billing:change')
  async portal(@CurrentOrg() org: OrgContext) {
    const row = await this.prisma.withOrg(org.organizationId, tx => tx.organization.findUniqueOrThrow({ where: { id: org.organizationId } }));
    if (!row.stripeCustomerId) throw new BadRequestException({ code: 'NO_STRIPE_CUSTOMER', message: '尚未建立 Stripe 订阅' });
    const session = await this.billing.client().billingPortal.sessions.create({ customer: row.stripeCustomerId, return_url: this.billing.webUrl() + '/billing' });
    return { url: session.url };
  }

  @Post('reconcile')
  @UseGuards(OrgContextGuard, PermissionsGuard)
  @RequirePermissions('billing:manage')
  async reconcile(@CurrentOrg() org: OrgContext) { return this.billing.reconcile(org.organizationId); }

  @Public()
  @Post('webhook')
  async webhook(@Req() req: RawBodyRequest<Request>) {
    const secret = this.setting<string>('STRIPE_WEBHOOK_SECRET');
    if (!secret) throw new ServiceUnavailableException({ code: 'STRIPE_NOT_CONFIGURED', message: 'Stripe webhook 未配置' });
    let event: Stripe.Event;
    try {
      const signature = req.headers['stripe-signature'];
      if (!req.rawBody || typeof signature !== 'string') throw new Error('signature required');
      event = this.billing.client().webhooks.constructEvent(req.rawBody, signature, secret);
    } catch { throw new UnauthorizedException({ code: 'STRIPE_SIGNATURE_INVALID', message: 'Stripe 签名无效' }); }
    return this.recovery ? this.recovery.receive('stripe',event) : this.billing.handle(event);
  }
}
