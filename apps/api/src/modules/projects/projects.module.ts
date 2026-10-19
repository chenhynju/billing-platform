import { BillingModule } from '../billing/billing.module';
import { Module } from '@nestjs/common';
import { ProjectsController } from './projects.controller';
import { AuditModule } from '../audit/audit.module';
import { RealtimeModule } from '../realtime/realtime.module';

@Module({
  imports: [AuditModule, RealtimeModule, BillingModule],
  controllers: [ProjectsController],
})
export class ProjectsModule {}
