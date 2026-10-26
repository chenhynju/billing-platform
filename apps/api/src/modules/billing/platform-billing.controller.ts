import { BillingRecoveryService } from './billing-recovery.service';
import { PrismaService } from '../../prisma/prisma.service';
import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { OrgContextGuard } from '../../common/guards/org-context.guard';
import { PlatformAdminGuard } from '../../common/guards/platform-admin.guard';
import { CurrentOrg, OrgContext } from '../../common/decorators/current-org.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PlatformBillingService } from './platform-billing.service';
import { StripeBillingService } from './stripe.service';
import { PayPalBillingService } from './paypal.service';
import { MeteringService } from './metering.service';
import { SubscriptionChangesService } from './subscription-changes.service';
import { RevenueService } from './revenue.service';
import { ChangePreviewDto } from './dto/platform-billing.dto';
import { BenefitsService } from './benefits.service';
import { BenefitDefinitionDto } from './dto/platform-billing.dto';
import { BillingCheckoutDto, CouponDto, PlanConfigDto, RefundDto, UsageDto } from './dto/platform-billing.dto';

@Controller('admin/billing')
@UseGuards(PlatformAdminGuard, OrgContextGuard)
export class PlatformBillingController {
  constructor(private readonly paypal: PayPalBillingService, private readonly billing: PlatformBillingService, private readonly stripe: StripeBillingService, private readonly prisma: PrismaService, private readonly benefits: BenefitsService, private readonly metering: MeteringService, private readonly changes: SubscriptionChangesService, private readonly revenue: RevenueService, private readonly recovery: BillingRecoveryService) {}
  @Get('paypal/configuration') paypalConfiguration() { return this.paypal.configuration(); }
  @Post('paypal/checkout') paypalCheckout(@Body() dto: BillingCheckoutDto, @CurrentOrg() org: OrgContext) { if(dto.interval==='fixed_term')throw new BadRequestException('固定期限一次付款仅支持 Stripe'); if((dto.seats??1)!==1)throw new BadRequestException('PayPal固定套餐数量必须为1'); return this.paypal.checkout(org.organizationId,dto.planCode,dto.interval); }
  @Post('paypal/reconcile') paypalReconcile(@CurrentOrg() org: OrgContext) { return this.paypal.reconcile(org.organizationId); }
  @Post('paypal/cancel') paypalCancel(@CurrentOrg() org: OrgContext) { return this.paypal.cancel(org.organizationId); }
  @Post('metering/flush') flush(@CurrentOrg() org: OrgContext) { return this.metering.flush(org.organizationId); }
  @Post('changes/preview') preview(@Body() dto: ChangePreviewDto, @CurrentOrg() org: OrgContext, @CurrentUser() user: {id:string}, @Req() req:Request) { return this.changes.preview(org.organizationId,dto,{id:user.id,traceId:req.traceId}); }
  @Post('changes/:id/confirm') confirm(@Param('id') id:string,@CurrentOrg() org:OrgContext,@CurrentUser() user:{id:string},@Req() req:Request) { return this.changes.confirm(org.organizationId,id,{id:user.id,traceId:req.traceId}); }
  @Get('revenue') exportRevenue(@Query('from') from:string,@Query('to') to:string,@CurrentOrg() org:OrgContext,@CurrentUser() user:{id:string},@Req() req:Request) { return this.revenue.report(org.organizationId,from,to,{id:user.id,traceId:req.traceId}); }
  @Get('benefit-definitions') definitions() { return this.benefits.definitions(); }
  @Post('benefit-definitions') define(@Body() dto: BenefitDefinitionDto, @CurrentOrg() org: OrgContext, @CurrentUser() user: { id: string }, @Req() req: Request) { return this.benefits.create(org.organizationId, dto, { id: user.id, traceId: req.traceId }); }
  @Post('portal') async portal(@CurrentOrg() org: OrgContext) {
    const row = await this.prisma.withOrg(org.organizationId, tx => tx.organization.findUniqueOrThrow({ where: { id: org.organizationId } }));
    if (!row.stripeCustomerId) throw new BadRequestException('客户尚未关联 Stripe');
    const session = await this.stripe.client().billingPortal.sessions.create({ customer: row.stripeCustomerId, return_url: this.stripe.webUrl() + '/payment-return' });
    return { url: session.url };
  }
  @Post('checkout') checkout(@Body() dto: BillingCheckoutDto, @CurrentOrg() org: OrgContext, @CurrentUser() user: {id:string}, @Req() req: Request) { return this.stripe.checkout(org.organizationId, dto.planCode, dto.interval, dto.seats ?? 1, {id:user.id,traceId:req.traceId}, dto.paymentMethod); }
  @Get('recovery') recoveryStatus(@CurrentOrg() org:OrgContext){return this.recovery.status(org.organizationId);}
  @Post('recovery/:id/retry') recoveryRetry(@Param('id') id:string,@CurrentOrg() org:OrgContext,@CurrentUser() user:{id:string},@Req() req:Request){return this.recovery.retry(org.organizationId,id,{id:user.id,traceId:req.traceId});}
  @Post('recovery/flush') recoveryFlush(@CurrentOrg() org:OrgContext,@CurrentUser() user:{id:string},@Req() req:Request){return this.recovery.flush(org.organizationId,{id:user.id,traceId:req.traceId});}
  @Get('plans') plans() { return this.billing.catalog(); }
  @Get('snapshot') snapshot(@CurrentOrg() org: OrgContext) { return this.billing.snapshot(org.organizationId); }
  @Post('plans') create(@Body() dto: PlanConfigDto, @CurrentOrg() org: OrgContext, @CurrentUser() user: { id: string }, @Req() req: Request) { return this.billing.createPlan(org.organizationId, dto, { id: user.id, traceId: req.traceId }); }
  @Patch('plans/:id') edit(@Param('id') id: string, @Body() dto: PlanConfigDto, @CurrentOrg() org: OrgContext, @CurrentUser() user: { id: string }, @Req() req: Request) { return this.billing.editPlan(org.organizationId, id, dto, { id: user.id, traceId: req.traceId }); }
  @Post('plans/:id/publish') publish(@Param('id') id: string, @CurrentOrg() org: OrgContext, @CurrentUser() user: { id: string }, @Req() req: Request) { return this.billing.publish(org.organizationId, id, { id: user.id, traceId: req.traceId }); }
  @Post('plans/:id/archive') archive(@Param('id') id: string, @CurrentOrg() org: OrgContext, @CurrentUser() user: { id: string }, @Req() req: Request) { return this.billing.archive(org.organizationId, id, { id: user.id, traceId: req.traceId }); }
  @Post('usage') usage(@Body() dto: UsageDto, @CurrentOrg() org: OrgContext, @CurrentUser() user: { id: string }, @Req() req: Request) { return this.billing.usage(org.organizationId, dto, { id: user.id, traceId: req.traceId }); }
  @Post('refunds') refund(@Body() dto: RefundDto, @CurrentOrg() org: OrgContext, @CurrentUser() user: { id: string }, @Req() req: Request) { return this.billing.refund(org.organizationId, dto, { id: user.id, traceId: req.traceId }); }
  @Post('coupons') coupon(@Body() dto: CouponDto, @CurrentOrg() org: OrgContext, @CurrentUser() user: { id: string }, @Req() req: Request) { return this.billing.coupon(org.organizationId, dto, { id: user.id, traceId: req.traceId }); }
  @Post('operations/:id/retry') retry(@Param('id') id: string, @CurrentOrg() org: OrgContext, @CurrentUser() user: { id: string }, @Req() req: Request) { return this.billing.dispatch(org.organizationId, id, { id: user.id, traceId: req.traceId }); }
  @Post('reconcile') async reconcile(@CurrentOrg() org: OrgContext) { return this.stripe.reconcile(org.organizationId); }
}
