ALTER TABLE bill_plan ADD COLUMN benefits JSONB NOT NULL DEFAULT '{}';
CREATE TABLE bill_benefit_definition (
 key TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
 unit TEXT NOT NULL DEFAULT '', options JSONB NOT NULL DEFAULT '[]', created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT benefit_kind CHECK (kind IN ('BOOLEAN','LIMIT','QUOTA','LEVEL'))
);
CREATE TABLE bill_benefit_usage (
 id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES org_organization(id) ON DELETE CASCADE,
 key TEXT NOT NULL REFERENCES bill_benefit_definition(key), period_start TIMESTAMP(3) NOT NULL,
 request_key TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity > 0), created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX bill_benefit_usage_org_request ON bill_benefit_usage(organization_id,request_key);
CREATE INDEX bill_benefit_usage_period ON bill_benefit_usage(organization_id,key,period_start);
ALTER TABLE bill_benefit_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE bill_benefit_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY benefit_usage_org ON bill_benefit_usage USING (organization_id = nullif(current_setting('app.current_org_id',true),'')) WITH CHECK (organization_id = nullif(current_setting('app.current_org_id',true),''));
