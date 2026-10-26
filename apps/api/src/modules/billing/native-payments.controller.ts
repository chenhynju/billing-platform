import { Body, Controller, Get, Header, HttpCode, Param, Post, Req, UseGuards, RawBodyRequest } from '@nestjs/common';
import { IsInt, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { Request } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { PlatformAdminGuard } from '../../common/guards/platform-admin.guard';
import { OrgContextGuard } from '../../common/guards/org-context.guard';
import { CurrentOrg, OrgContext } from '../../common/decorators/current-org.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { NativePaymentsService } from './native-payments.service';
class CheckoutDto { @IsString() @MaxLength(40) planCode:string; @IsInt() @Min(1) @Max(1000000) seats:number; @IsString() @MinLength(8) @MaxLength(100) key:string; }
@Controller('admin/billing/native')
@UseGuards(PlatformAdminGuard,OrgContextGuard)
export class NativePaymentsAdminController {
  constructor(private readonly billing:NativePaymentsService){}
  @Get() orders(@CurrentOrg() org:OrgContext){return this.billing.orders(org.organizationId);}
  @Post(':provider/checkout') checkout(@Param('provider') p:string,@Body() b:CheckoutDto,@CurrentOrg() org:OrgContext,@CurrentUser() user:{id:string},@Req() req:Request){return this.billing.checkout(p,org.organizationId,b,{id:user.id,traceId:req.traceId});}
  @Post('orders/:id/reconcile') reconcile(@Param('id') id:string,@CurrentOrg() org:OrgContext){return this.billing.reconcile(org.organizationId,id);}
}
@Controller('billing/native')
export class NativePaymentsWebhookController {
  constructor(private readonly billing:NativePaymentsService){}
  @Public() @Post('wechat/webhook/:id') @HttpCode(200) wechat(@Param('id') id:string,@Req() req:RawBodyRequest<Request>){return this.billing.webhook('wechat',id,req.rawBody?.toString('utf8')??'',req.headers,{});}
  @Public() @Post('alipay/webhook/:id') @HttpCode(200) @Header('Content-Type','text/plain; charset=utf-8') alipay(@Param('id') id:string,@Req() req:RawBodyRequest<Request>){return this.billing.webhook('alipay',id,'',req.headers,req.body);}
}
