import { Controller, Post, Req, RawBodyRequest, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Request } from 'express';
import { Resend } from 'resend';
import { Public } from '../../common/decorators/public.decorator';
import { EmailDeliveryService } from './email-delivery.service';

@Controller('billing/email')
export class EmailDeliveryController {
  constructor(private readonly config:ConfigService,private readonly delivery:EmailDeliveryService){}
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
