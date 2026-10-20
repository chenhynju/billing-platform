ALTER TABLE bill_plan ADD COLUMN purchase_mode TEXT NOT NULL DEFAULT 'RECURRING' CHECK(purchase_mode IN ('RECURRING','FIXED_TERM')), ADD COLUMN term_days INTEGER NOT NULL DEFAULT 30 CHECK(term_days BETWEEN 1 AND 1095), ADD COLUMN term_minor INTEGER NOT NULL DEFAULT 0 CHECK(term_minor BETWEEN 0 AND 100000000), ADD COLUMN stripe_term_price_id TEXT;
CREATE UNIQUE INDEX bill_plan_stripe_term_price_id_key ON bill_plan(stripe_term_price_id);
CREATE INDEX bill_subscription_expiry ON bill_subscription(provider,status,current_period_end);
ALTER TABLE bill_operation DROP CONSTRAINT bill_operation_kind_valid;
ALTER TABLE bill_operation ADD CONSTRAINT bill_operation_kind_valid CHECK(kind IN ('USAGE','REFUND','COUPON','METER','CHANGE','DUNNING','FIXED_TERM'));
