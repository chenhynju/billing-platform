ALTER TABLE org_organization ADD COLUMN trial_claimed_at TIMESTAMP(3), ADD COLUMN trial_checkout_attempt_id TEXT;
ALTER TABLE bill_plan ADD COLUMN trial_days INTEGER NOT NULL DEFAULT 0 CHECK(trial_days BETWEEN 0 AND 30), ADD COLUMN seat_based BOOLEAN NOT NULL DEFAULT false, ADD COLUMN pricing_mode TEXT NOT NULL DEFAULT 'FIXED' CHECK(pricing_mode IN ('FIXED','MIXED','METERED')), ADD COLUMN meters JSONB NOT NULL DEFAULT '[]';
ALTER TABLE bill_subscription ADD COLUMN provider_status TEXT, ADD COLUMN trial_end TIMESTAMP(3);
ALTER TABLE bill_operation ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0, ADD COLUMN next_attempt_at TIMESTAMP(3), ADD COLUMN lease_token TEXT, ADD COLUMN lease_until TIMESTAMP(3);
ALTER TABLE bill_operation DROP CONSTRAINT bill_operation_kind_valid;
ALTER TABLE bill_operation ADD CONSTRAINT bill_operation_kind_valid CHECK(kind IN ('USAGE','REFUND','COUPON','METER','CHANGE','DUNNING'));
ALTER TABLE bill_invoice ADD COLUMN details JSONB NOT NULL DEFAULT '[]', ADD COLUMN invoice_pdf TEXT, ADD COLUMN due_at TIMESTAMP(3), ADD COLUMN attempt_count INTEGER NOT NULL DEFAULT 0, ADD COLUMN next_payment_at TIMESTAMP(3);
CREATE INDEX bill_operation_delivery ON bill_operation(organization_id,kind,status,next_attempt_at);
