import { Body, Controller, Get, Header, Param, Post, Req, UseGuards } from '@nestjs/common';
import { IsInt, IsObject, IsString, MaxLength, Min } from 'class-validator';
import { PlatformAdminGuard } from '../../common/guards/platform-admin.guard';
import { OrgContextGuard } from '../../common/guards/org-context.guard';
import { CurrentOrg, OrgContext } from '../../common/decorators/current-org.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Request } from 'express';
import { ChannelConfigService } from './channel-config.service';
class SaveDto { @IsObject() values:Record<string,string>; @IsInt() @Min(0) revision:number; @IsString() @MaxLength(200) password:string; }
class RevealDto { @IsString() field:string; @IsString() @MaxLength(200) password:string; }
@Controller('admin/billing/channels')
@UseGuards(PlatformAdminGuard,OrgContextGuard)
export class ChannelConfigController {
  constructor(private readonly channels:ChannelConfigService){}
  @Get() @Header('Cache-Control','no-store') list(){return this.channels.list();}
  @Post(':provider') @Header('Cache-Control','no-store') save(@Param('provider') p:string,@Body() b:SaveDto,@CurrentOrg() org:OrgContext,@CurrentUser() user:{id:string},@Req() req:Request){return this.channels.save(p,b.values,b.revision,b.password,{id:user.id,organizationId:org.organizationId,traceId:req.traceId});}
  @Post(':provider/secret') @Header('Cache-Control','no-store') secret(@Param('provider') p:string,@Body() b:RevealDto,@CurrentOrg() org:OrgContext,@CurrentUser() user:{id:string},@Req() req:Request){return this.channels.secret(p,b.field,b.password,{id:user.id,organizationId:org.organizationId,traceId:req.traceId});}
}
