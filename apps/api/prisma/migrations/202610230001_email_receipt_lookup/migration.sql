-- Signed callback resolves only an exact mail provider receipt, never arbitrary tenant rows.
CREATE POLICY bill_email_receipt_lookup ON bill_operation FOR SELECT
USING (kind = 'BILLING_EMAIL' AND external_id = NULLIF(current_setting('app.email_receipt_lookup', true), ''));
CREATE INDEX bill_operation_email_receipt ON bill_operation(external_id) WHERE kind = 'BILLING_EMAIL';
