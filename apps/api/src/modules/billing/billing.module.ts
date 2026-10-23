import { BillingRecoveryService } from './billing-recovery.service';
import { BillingNotificationsService } from './billing-notifications.service';
import { MailModule } from '../mail/mail.module';
import { EmailDeliveryController } from './email-delivery.controller';
import { EmailDeliveryService } from './email-delivery.service';
import { Module } from '@nestjs/common';
import { BillingController } from './billing.controller';
import { AuditModule } from '../audit/audit.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { WebhookIngestService } from './webhook-ingest.service';
import { BillingLifecycleService } from './billing-lifecycle.service';
import { StripeController } from './stripe.controller';
import { StripeBillingService } from './stripe.service';
import { CheckoutCoordinator } from './checkout-coordinator.service';
import { PlatformBillingController } from './platform-billing.controller';
import { PlatformBillingService } from './platform-billing.service';
import { SubscriptionChangesService } from './subscription-changes.service';
import { RevenueService } from './revenue.service';
import { MeteringService } from './metering.service';
import { PayPalController } from './paypal.controller';
import { PayPalBillingService } from './paypal.service';
import { BenefitsService } from './benefits.service';

@Module({ imports: [AuditModule, RealtimeModule, MailModule], controllers: [EmailDeliveryController, BillingController, StripeController, PayPalController, PlatformBillingController], providers: [EmailDeliveryService, BillingNotificationsService, BillingRecoveryService, PayPalBillingService, WebhookIngestService, BillingLifecycleService, StripeBillingService, CheckoutCoordinator, PlatformBillingService, BenefitsService, MeteringService, SubscriptionChangesService, RevenueService], exports: [BenefitsService, MeteringService] })
export class BillingModule {}
