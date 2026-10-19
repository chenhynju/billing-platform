"""Run only on intended host; creates isolated sandbox env, never prints secrets."""
from pathlib import Path
import secrets,shlex
root=Path('/opt/billandcharge');root.mkdir(mode=0o700,exist_ok=True)
if (root/'billing.env').exists():raise SystemExit('Existing billing environment: refuse overwrite')
def env(p):
 out={}
 for line in Path(p).read_text().splitlines():
  if '=' not in line or line.lstrip().startswith('#'):continue
  k,v=line.split('=',1)
  try:out[k.strip()]=shlex.split(v)[0] if v.strip() else ''
  except ValueError:pass
 return out
source=env('/opt/teamspace/.env.production')
if not source.get('STRIPE_SECRET_KEY','').startswith(('sk_test_','rk_test_')) or source.get('PAYPAL_ENV')!='sandbox':raise SystemExit('Only test/sandbox source credentials allowed')
admin=secrets.token_hex(24);app=secrets.token_hex(24);password=secrets.token_urlsafe(24)
common={'RELEASE_TAG':'sandbox-v1','POSTGRES_PASSWORD':admin,'BILLING_ENV_FILE':'./billing.env','DATABASE_URL':f'postgresql://billing_app:{app}@postgres:5432/billing','JWT_SECRET':secrets.token_hex(48),'WEB_URL':'https://billing.purelamp.uk','EMAIL_PROVIDER':'resend','EMAIL_FROM':'PureLamp <contact@purelamp.uk>','BILLING_MODE':'stripe','BILLING_CURRENCY':'USD','ALLOW_LIVE_BILLING':'false','BILLING_WORKER_ENABLED':'false','PAYPAL_ENV':'sandbox','PAYPAL_CURRENCY':'USD','PUBLIC_WEBHOOK_BASE_URL':'https://billing-api.purelamp.uk'}
for k in ['STRIPE_SECRET_KEY','PAYPAL_CLIENT_ID','PAYPAL_CLIENT_SECRET']:common[k]=source[k]
common.update(env(root/'resend-transfer.env'))
def write(name,values):
 p=root/name;p.write_text(''.join(k+'='+shlex.quote(v)+'\n' for k,v in values.items()));p.chmod(0o600)
write('billing.env',common)
write('billing-admin.env',{'DATABASE_URL':f'postgresql://postgres:{admin}@postgres:5432/billing','DATABASE_ADMIN_URL':f'postgresql://postgres:{admin}@postgres:5432/billing','BILLING_BOOTSTRAP_CONFIRM':'billing-platform-empty','SANDBOX_ADMIN_EMAIL':'billing-sandbox@purelamp.uk','SANDBOX_ADMIN_PASSWORD':password})
write('sandbox-access.env',{'SANDBOX_ADMIN_EMAIL':'billing-sandbox@purelamp.uk','SANDBOX_ADMIN_PASSWORD':password})
(root/'create-role.sql').write_text("CREATE ROLE billing_app LOGIN PASSWORD '"+app+"' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT;\nGRANT USAGE ON SCHEMA public TO billing_app;\nGRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO billing_app;\nGRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO billing_app;\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO billing_app;\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO billing_app;\n")
(root/'create-role.sql').chmod(0o600)
print('Independent test-only payment credentials and random application/database credentials saved with mode 0600.')
