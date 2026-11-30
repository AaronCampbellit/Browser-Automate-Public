import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { pool } from '../src/orchestrator/db.ts';
import { settings } from '../src/orchestrator/config.ts';
// Each test run gets a disposable database, never truncates the configured application database.
const config=settings(), url=new URL(config.databaseUrl), name=`rba_test_${randomUUID().replaceAll('-','')}`;
const admin=pool(config.databaseUrl);
try {
  await admin.query(`CREATE DATABASE "${name}"`); url.pathname='/'+name;
  const child=spawn(process.execPath,['--test',...process.argv.slice(2),'test/backend/integration.ts'],{stdio:'inherit',env:{...process.env,RBA_TEST_DATABASE_URL:url.toString()}});
  const code=await new Promise<number>(resolve=>{child.once('exit',code=>resolve(code??1));child.once('error',()=>resolve(1));});
  process.exitCode=code;
} finally { await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); await admin.end(); }
