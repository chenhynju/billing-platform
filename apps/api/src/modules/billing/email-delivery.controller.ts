import { Controller, Post, Req, RawBodyRequest, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { Resend } from 'resend';
import { createHmac, timingSafeEqual } from 'crypto';
import { Public } from '../../common/decorators/public.decorator';
import { EmailDeliveryService } from './email-delivery.service';

@Controller('billing/email')
export class EmailDeliveryController {
  constructor(private readonly config:ConfigService,private readonly delivery:EmailDeliveryService){}
  @Public()
  @Post('routed-webhook')
  async routed(@Req() req:RawBodyRequest<Request>){
    const secret=this.config.get<string>('MAIL_ROUTER_SECRET');
    if(!secret||secret.length<32)throw new ServiceUnavailableException('邮件路由未配置');
    const id=req.header('x-mail-event-id'),time=req.header('x-mail-timestamp'),signature=req.header('x-mail-signature');
    if(!req.rawBody||!id||!time||!/^\d+$/.test(time)||Math.abs(Date.now()/1000-Number(time))>300||!signature||!/^[a-f0-9]{64}$/.test(signature))throw new UnauthorizedException('邮件路由签名无效');
    const expected=createHmac('sha256',secret).update(`${time}.${id}.${req.rawBody.toString('utf8')}`).digest();
    if(!timingSafeEqual(expected,Buffer.from(signature,'hex')))throw new UnauthorizedException('邮件路由签名无效');
    const e=JSON.parse(req.rawBody.toString('utf8'));
    if(e.eventId!==id||e.app!=='billandcharge'||e.module!=='billing_email')throw new UnauthorizedException('邮件路由归属错误');
    // Existing receive() resolves the provider receipt and tenant from our database.
    return this.delivery.receive(id,{type:e.type,created_at:e.occurredAt,data:{email_id:e.emailId}});
  }
  @Public()
  @Post('webhook')
  async webhook(@Req() req:RawBodyRequest<Request>){
    const secret=this.config.get<string>('RESEND_WEBHOOK_SECRET');
    if(!secret)throw new ServiceUnavailableException('邮件回调未配置');
    let event:any;
    try{
      const id=req.headers['svix-id'],timestamp=req.headers['svix-timestamp'],signature=req.headers['svix-signature'];
      if(!req.rawBody||typeof id!=='string'||typeof timestamp!=='string'||typeof signature!=='string')throw Error();
      event=new Resend('re_webhook_verification_only').webhooks.verify({payload:req.rawBody.toString('utf8'),headers:{id,timestamp,signature},webhookSecret:secret});
    }catch{throw new UnauthorizedException('邮件回调签名无效');}
    return this.delivery.receive(String(req.headers['svix-id']),event);
  }
}
