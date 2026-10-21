#!/usr/bin/env python3
"""Online consistent backup + isolated restoration of ONLY billing-platform.

Run on the sandbox host. Secrets and raw backups never leave its private directory.
Uses the cached postgres:16-alpine image, no network and no published ports.
"""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tarfile
import time

ROOT = Path('/opt/billandcharge')
PG = 'billing-platform-postgres-1'
API = 'billing-platform-api-1'
os.umask(0o077)

def run(args, data=None, timeout=120):
    result = sp.run(args, input=data, text=True, stdout=sp.PIPE, stderr=sp.PIPE, timeout=timeout)
    if result.returncode:
        raise RuntimeError('Command failed: ' + args[0] + ': ' + result.stderr[:700])
    return result.stdout.strip()

def sql(container, database, query, user='postgres'):
    return run(['docker','exec','-i',container,'psql','-X','-A','-t','-q','-v','ON_ERROR_STOP=1','-U',user,'-d',database], query)

def sha(path):
    h=hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda:f.read(1024*1024),b''): h.update(block)
    return h.hexdigest()

def digest_query(tables):
    parts=[]
    for table in tables:
        if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*',table): raise RuntimeError('Unexpected table identifier')
        parts.append("SELECT '%s' AS name,count(*) AS n,md5(coalesce(string_agg(row_to_json(t)::text,E'\\n' ORDER BY row_to_json(t)::text COLLATE \"C\"),'')) AS digest FROM public.\"%s\" t"%(table,table))
    return "SET LOCAL TIME ZONE 'UTC'; SELECT jsonb_object_agg(name,jsonb_build_object('count',n,'digest',digest)) FROM ("+' UNION ALL '.join(parts)+') x;'

def main():
    if shutil.disk_usage('/').free < 1024**3: raise RuntimeError('Require at least 1GiB free before drill')
    available=int(next(x.split()[1] for x in Path('/proc/meminfo').read_text().splitlines() if x.startswith('MemAvailable:')))*1024
    if available<1024**3: raise RuntimeError('Require 1GiB available memory for the isolated restore stack')
    run(['docker','image','inspect','postgres:16-alpine','--format','{{.Id}}'])
    stamp=dt.datetime.now(dt.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    stage=(ROOT/'backups'/('restore-drill-'+stamp)).resolve()
    if not stage.is_relative_to((ROOT/'backups').resolve()): raise RuntimeError('Unsafe backup path')
    stage.mkdir(mode=0o700,parents=True,exist_ok=False)
    evidence={'status':'running','startedAt':stamp,'scope':'billing-platform only','checks':[]}
    def check(name,value):
        if not value: raise RuntimeError(name)
        evidence['checks'].append({'name':name,'pass':True})
        print('PASS '+name,flush=True)
    holder=None
    container='billing-restore-drill-'+stamp.lower()
    created=False
    services=[]
    try:
        # Keep this exporting transaction alive while pg_dump and expected hashes use its snapshot.
        holder=sp.Popen(['docker','exec','-i',PG,'psql','-X','-A','-t','-q','-v','ON_ERROR_STOP=1','-U','postgres','-d','billing'],stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.PIPE,text=True,bufsize=1)
        holder.stdin.write("BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL idle_in_transaction_session_timeout='180s'; SELECT pg_export_snapshot();\n");holder.stdin.flush()
        snapshot=holder.stdout.readline().strip()
        if not re.fullmatch('[0-9A-Fa-f-]+',snapshot): raise RuntimeError('Snapshot export failed')
        prefix="BEGIN ISOLATION LEVEL REPEATABLE READ; SET TRANSACTION SNAPSHOT '%s'; "%snapshot
        tables=json.loads(sql(PG,'billing',prefix+"SELECT json_agg(tablename ORDER BY tablename) FROM pg_tables WHERE schemaname='public'; COMMIT;"))
        expected=json.loads(sql(PG,'billing',prefix+digest_query(tables)+' COMMIT;'))
        policy_query="SELECT jsonb_object_agg(c.relname,jsonb_build_object('enabled',c.relrowsecurity,'forced',c.relforcerowsecurity,'policies',(SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid))) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r';"
        policies=json.loads(sql(PG,'billing',prefix+policy_query+' COMMIT;'))
        objects=json.loads(sql(PG,'billing',prefix+"SELECT coalesce(json_agg(json_build_object('id',id,'objectKey',object_key,'size',size)),'[]'::json) FROM prj_file; COMMIT;"))
        dump=stage/'database.dump'
        with dump.open('wb') as output:
            result=sp.run(['docker','exec',PG,'pg_dump','-U','postgres','-d','billing','-Fc','--snapshot='+snapshot],stdout=output,stderr=sp.PIPE,timeout=120)
            if result.returncode: raise RuntimeError('Snapshot pg_dump failed')
        holder.stdin.write('COMMIT;\n');holder.stdin.close();holder.wait(timeout=15);holder=None
        check('consistent exported snapshot dumped without stopping API',dump.stat().st_size>0)
        uploads=stage/'uploads';uploads.mkdir(mode=0o700)
        run(['docker','cp',API+':/data/uploads/.',str(uploads)])
        manifest={}
        for p in sorted(uploads.rglob('*')):
            if p.is_symlink(): raise RuntimeError('Refuse symlinks in upload backup')
            if p.is_file(): manifest[p.relative_to(uploads).as_posix()]=sha(p)
        for obj in objects:
            p=(uploads/obj['objectKey']).resolve()
            if not p.is_relative_to(uploads.resolve()) or not p.is_file() or p.stat().st_size!=obj['size']: raise RuntimeError('Referenced upload missing from backup')
        state=json.loads((ROOT/'advanced-sandbox-state.json').read_text())
        canary=state['orgs']['backup']
        check('authorized uploaded canary is present with expected bytes',manifest.get(canary['objectKey'])==canary['sha256'])
        (stage/'expected.json').write_text(json.dumps(expected,indent=2))
        (stage/'files.json').write_text(json.dumps(manifest,indent=2))
        (stage/'database.sha256').write_text(sha(dump)+'\n')
        archive=stage/'billing-backup.tar.gz'
        with tarfile.open(archive,'w:gz') as tar:
            for name in ['database.dump','expected.json','files.json','database.sha256','uploads']: tar.add(stage/name,arcname=name)
        # Restore from a freshly extracted archive, not from the original staging files.
        extracted=stage/'extracted';extracted.mkdir(mode=0o700)
        with tarfile.open(archive,'r:gz') as tar:
            members=tar.getmembers()
            for member in members:
                target=(extracted/member.name).resolve()
                if not target.is_relative_to(extracted.resolve()) or not (member.isdir() or member.isfile()): raise RuntimeError('Unsafe archive member')
            tar.extractall(extracted,members=members)
        check('archive database checksum matches before restore',sha(extracted/'database.dump')==(extracted/'database.sha256').read_text().strip())
        run(['docker','run','-d','--rm','--pull=never','--name',container,'--label','billing.scope=restore-drill','--network','none','--memory','256m','--cpus','0.5','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16-alpine','-c','shared_buffers=32MB','-c','work_mem=2MB','-c','maintenance_work_mem=32MB'])
        created=True
        for _ in range(40):
            if sp.run(['docker','exec',container,'pg_isready','-U','postgres'],stdout=sp.DEVNULL,stderr=sp.DEVNULL).returncode==0: break
            time.sleep(1)
        run(['docker','exec',container,'createdb','-U','postgres','restored'])
        with (extracted/'database.dump').open('rb') as source:
            result=sp.run(['docker','exec','-i',container,'pg_restore','-U','postgres','-d','restored','--no-owner','--no-privileges','--exit-on-error'],stdin=source,stdout=sp.PIPE,stderr=sp.PIPE,timeout=120)
            if result.returncode: raise RuntimeError('Isolated pg_restore failed: '+result.stderr.decode()[:700])
        actual=json.loads(sql(container,'restored','BEGIN; '+digest_query(tables)+' COMMIT;'))
        check('every application table count and row digest matches the snapshot',actual==expected)
        restored_policies=json.loads(sql(container,'restored',policy_query))
        check('RLS enabled/forced flags and policy counts preserved',restored_policies==policies)
        run(['docker','cp',str(extracted/'uploads'),container+':/restored-uploads'])
        for relative,value in manifest.items():
            output=run(['docker','exec',container,'sha256sum','/restored-uploads/'+relative])
            if output.split()[0]!=value: raise RuntimeError('Restored upload checksum differs')
        check('all restored upload checksums match including the API canary',len(manifest)>0)
        sql(container,'restored',"CREATE ROLE billing_restore_app LOGIN PASSWORD 'isolated_restore_only' NOSUPERUSER NOBYPASSRLS; GRANT USAGE ON SCHEMA public TO billing_restore_app; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO billing_restore_app; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO billing_restore_app;")
        check('restored app role cannot bypass RLS',sql(container,'restored',"SELECT rolsuper::text||':'||rolbypassrls::text FROM pg_roles WHERE rolname='billing_restore_app';")=='false:false')
        check('unscoped restored financial data is denied',sql(container,'restored','SELECT count(*) FROM bill_invoice;',user='billing_restore_app')=='0')
        tenant=state['orgs']['trial']['orgId']
        if not re.fullmatch('[A-Za-z0-9_-]+',tenant): raise RuntimeError('Invalid tenant ID')
        visible=int(sql(container,'restored',"BEGIN; SET LOCAL app.current_org_id='%s'; SELECT count(*) FROM bill_invoice; COMMIT;"%tenant,user='billing_restore_app'))
        foreign=int(sql(container,'restored',"BEGIN; SET LOCAL app.current_org_id='%s'; SELECT count(*) FROM bill_invoice WHERE organization_id<>'%s'; COMMIT;"%(tenant,tenant),user='billing_restore_app'))
        check('restored tenant can read its invoices and no foreign invoices',visible>0 and foreign==0)
        inspection=json.loads(run(['docker','inspect',container]))[0]
        check('drill has no network or published ports',inspection['HostConfig']['NetworkMode']=='none' and not inspection['HostConfig']['PortBindings'])
        # Share only the isolated database container's network namespace (it has no external network).
        redis_name=container+'-redis'
        run(['docker','run','-d','--rm','--pull=never','--name',redis_name,'--label','billing.scope=restore-drill','--network','container:'+container,'--memory','64m','redis:7-alpine','redis-server','--maxmemory','32mb','--maxmemory-policy','allkeys-lru'])
        services.append(redis_name)
        restored_uploads=extracted/'uploads'
        for p in [restored_uploads,*restored_uploads.rglob('*')]:
            os.chmod(p,0o755 if p.is_dir() else 0o644)
        api_name=container+'-api'
        api_image=run(['docker','inspect',API,'--format','{{.Config.Image}}'])
        api_args=['docker','run','-d','--rm','--pull=never','--name',api_name,'--label','billing.scope=restore-drill','--network','container:'+container,'--memory','384m','--cpus','0.5','-v',str(restored_uploads)+':/data/uploads:ro']
        environment={'DATABASE_URL':'postgresql://billing_restore_app:isolated_restore_only@127.0.0.1:5432/restored','JWT_SECRET':'isolated-restore-drill-synthetic-only-credential','REDIS_URL':'redis://127.0.0.1:6379','APP_PORT':'3001','BILLING_MODE':'stripe','ALLOW_LIVE_BILLING':'false','BILLING_WORKER_ENABLED':'false','BILLING_RECOVERY_WORKER_ENABLED':'false','EMAIL_PROVIDER':'console','WEB_URL':'http://restore.invalid','UPLOAD_ROOT':'/data/uploads'}
        for k,v in environment.items(): api_args.extend(['-e',k+'='+v])
        api_args.append(api_image)
        run(api_args);services.append(api_name)
        ready=False
        for _ in range(40):
            result=sp.run(['docker','exec',api_name,'node','-e',"fetch('http://127.0.0.1:3001/api/v1/health/ready').then(r=>{process.exitCode=r.ok?0:1}).catch(()=>{process.exitCode=1})"],stdout=sp.DEVNULL,stderr=sp.DEVNULL)
            if result.returncode==0: ready=True;break
            time.sleep(1)
        check('restored full API starts with isolated database and Redis',ready)
        access={}
        for line in (ROOT/'sandbox-access.env').read_text().splitlines():
            if '=' in line and not line.startswith('#'):
                key,value=line.split('=',1);access[key]=value.strip().strip("'\"")
        args={'email':access['SANDBOX_ADMIN_EMAIL'],'password':access['SANDBOX_ADMIN_PASSWORD'],'orgId':canary['orgId'],'foreignOrgId':tenant,'fileId':canary['fileId'],'sha256':canary['sha256']}
        node="""const crypto=require('node:crypto');const p=JSON.parse(process.env.RESTORE_INPUT||'{}');
async function test(p){const base='http://127.0.0.1:3001/api/v1';const r=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:p.email,password:p.password})});if(!r.ok)throw Error('Restored login failed');const token=(await r.json()).accessToken;const headers={authorization:'Bearer '+token,'x-organization-id':p.orgId};const f=await fetch(base+'/files/'+p.fileId+'/download',{headers});if(!f.ok||crypto.createHash('sha256').update(Buffer.from(await f.arrayBuffer())).digest('hex')!==p.sha256)throw Error('Restored authorized download failed');const denied=await fetch(base+'/files/'+p.fileId+'/download',{headers:{...headers,'x-organization-id':p.foreignOrgId}});if(![403,404].includes(denied.status))throw Error('Restored tenant isolation failed');console.log(JSON.stringify({login:true,downloadHash:true,foreignAccessDenied:true}));}
"""+'\ntest('+json.dumps(args)+").catch(e=>{console.error(e.message);process.exitCode=1});"
        outcome=json.loads(run(['docker','exec','-i',api_name,'node'],node))
        check('restored login and authorized file download succeed through actual API',outcome.get('login') and outcome.get('downloadHash'))
        check('restored API denies foreign-organization file access',outcome.get('foreignAccessDenied'))
        check('original API and database remain running',run(['docker','inspect',API,'--format','{{.State.Running}}'])=='true' and run(['docker','inspect',PG,'--format','{{.State.Running}}'])=='true')
        health=json.loads(run(['curl','-fsS','--max-time','10','http://127.0.0.1:3111/api/v1/health/ready']))
        check('original API remains ready with database and Redis',health.get('status')=='ok')
        evidence.update(status='passed',tableCount=len(tables),rowCounts={k:v['count'] for k,v in expected.items()},uploadCount=len(manifest),canaryFileId=canary['fileId'],archiveSha256=sha(archive),archiveBytes=archive.stat().st_size,backupDirectory=str(stage),restoreContainer=container,network='none',memoryLimitBytes=inspection['HostConfig']['Memory'],apiStopped=False)
    except Exception as error:
        evidence.update(status='failed',error=str(error))
        raise
    finally:
        if holder:
            try: holder.stdin.close();holder.wait(timeout=10)
            except Exception: holder.terminate()
        if created:
            for service in reversed(services): run(['docker','stop','-t','10',service],timeout=30)
            run(['docker','stop',container],timeout=45)
            evidence['isolatedContainerStoppedAndRemoved']=True
        evidence['finishedAt']=dt.datetime.now(dt.timezone.utc).isoformat()
        (stage/'acceptance.json').write_text(json.dumps(evidence,indent=2))
        (ROOT/'backup-restore-acceptance.json').write_text(json.dumps(evidence,indent=2))
        print(json.dumps(evidence),flush=True)

if __name__=='__main__': main()
