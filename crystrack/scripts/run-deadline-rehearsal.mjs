/** Run the existing browser suite on a disposable local-only stack. */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { localSql, readLocalKeys, ROOT } from './local-supabase.mjs';
import { localEnvironment } from './local-supabase-policy.mjs';
const origin = 'http://127.0.0.1:3013';
const keys = readLocalKeys();
const postgresVersion = localSql('SHOW server_version;');
if (!/^17\./.test(postgresVersion)) throw new Error('Deadline rehearsal requires PostgreSQL 17; found ' + postgresVersion);
console.log('Verified isolated Supabase database: PostgreSQL ' + postgresVersion);
const blank = Object.fromEntries(fs.readFileSync(ROOT+'/.env.example','utf8').split('\n')
  .filter(line => /^[A-Z][A-Z0-9_]*=/.test(line)).map(line => [line.split('=')[0], '']));
const env = { ...localEnvironment(process.env), ...blank, ...keys, NEXT_PUBLIC_APP_URL: origin,
  NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production', CI: 'true', CRYSTRACK_CHROMIUM_PATH: process.env.CRYSTRACK_CHROMIUM_PATH || '' };
const next = ROOT+'/node_modules/next/dist/bin/next';
const built = spawnSync(process.execPath, [next,'build'], {cwd:ROOT,env,stdio:'inherit'});
if(built.status!==0) throw new Error('Normal local build failed');
const server = spawn(process.execPath,[next,'start','--hostname','127.0.0.1','--port','3013'],{cwd:ROOT,env,stdio:'inherit'});
try {
  let ready=false;
  for(let i=0;i<90;i++){
    if(server.exitCode!==null) throw new Error('Local app exited');
    try {const r=await fetch(origin+'/api/health',{signal:AbortSignal.timeout(3000)}); if(r.ok){ready=true;break;}}catch{}
    await new Promise(r=>setTimeout(r,1000));
  }
  if(!ready) throw new Error('Local app did not become healthy');
  const result=spawnSync(process.execPath,['scripts/test-deadlines-local.mjs',origin],{cwd:ROOT,env,stdio:'inherit'});
  if(result.status!==0) throw new Error('Signed-in deadline browser rehearsal failed');
} finally {server.kill('SIGTERM');}
