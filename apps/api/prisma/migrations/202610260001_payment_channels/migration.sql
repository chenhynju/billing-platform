-- Platform credentials are not tenant configuration and must never appear in sys_config.
CREATE TABLE bill_channel_secret (
  provider text NOT NULL CHECK (provider IN ('stripe','paypal','wechat','alipay')),
  revision integer NOT NULL CHECK (revision > 0),
  ciphertext text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, revision)
);
ALTER TABLE bill_channel_secret ENABLE ROW LEVEL SECURITY;
ALTER TABLE bill_channel_secret FORCE ROW LEVEL SECURITY;
CREATE POLICY channel_runtime_read ON bill_channel_secret FOR SELECT
  USING (current_setting('app.channel_vault', true) = 'on');
CREATE POLICY channel_admin_insert ON bill_channel_secret FOR INSERT
  WITH CHECK (current_setting('app.channel_vault', true) = 'on');
-- Immutable revisions preserve the account/signature material of in-flight orders.
CREATE TABLE bill_native_order (
  id text PRIMARY KEY,
  organization_id text NOT NULL REFERENCES org_organization(id),
  provider text NOT NULL CHECK (provider IN ('wechat','alipay')),
  revision integer NOT NULL,
  request_key text NOT NULL,
  snapshot jsonb NOT NULL,
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','UNKNOWN','OPEN','PAID','CLOSED','REFUND_PENDING','REFUNDED')),
  qr_url text,
  transaction_id text,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id,request_key),
  UNIQUE (provider,transaction_id),
  FOREIGN KEY(provider,revision) REFERENCES bill_channel_secret(provider,revision)
);
ALTER TABLE bill_native_order ENABLE ROW LEVEL SECURITY;
ALTER TABLE bill_native_order FORCE ROW LEVEL SECURITY;
CREATE POLICY native_tenant ON bill_native_order
  USING (organization_id = current_setting('app.current_org_id',true))
  WITH CHECK (organization_id = current_setting('app.current_org_id',true));
CREATE POLICY native_callback_lookup ON bill_native_order FOR SELECT
  USING (id = current_setting('app.native_order_lookup',true));
CREATE INDEX native_order_pending ON bill_native_order(state,created_at);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='billing_app') THEN
    GRANT SELECT,INSERT ON bill_channel_secret TO billing_app;
    GRANT SELECT,INSERT,UPDATE ON bill_native_order TO billing_app;
  END IF;
END $$;
