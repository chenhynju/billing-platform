ALTER TABLE bill_operation DROP CONSTRAINT bill_operation_kind_valid;
ALTER TABLE bill_operation ADD CONSTRAINT bill_operation_kind_valid
CHECK (kind IN ('USAGE','REFUND','COUPON','METER','CHANGE','DUNNING','FIXED_TERM','WEBHOOK','RECONCILE','ALERT','BILLING_EMAIL'));
