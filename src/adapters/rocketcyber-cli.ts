import { guardPage } from '../request-guard.ts';
import { failureDiagnostics, readFailure, networkFailure } from '../diagnostics.ts';
import { chromium } from 'playwright';
import type { Browser, BrowserContext } from 'playwright';
import { createServer, createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { EncryptedFiles } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { Failure, requireThat, safeFailure } from '../errors.ts';
import { rcConfig, rcSession, rcCollect, rcAllowed, rcDocument, rcUrl, rcInventory, RC_CONTEXT, RC_RESULT, RC_ORIGIN } from './rocketcyber-contract.ts';

const encrypted = new EncryptedFiles('/credentials/key.pem');
const bridge = createServer(client => { const upstream = createConnection('/egress/proxy.sock'); client.on('error', () => upstream.destroy()); upstream.on('error', () => client.destroy()); client.pipe(upstream).pipe(client); });
let browser: Browser | undefined, stage = 'browser_start', authenticationBlocked = false;
const diagnostics:Record<string,unknown>={endpoint:'inventory'};
const abort = new AbortController(), timer = setTimeout(() => { abort.abort(); void browser?.close(); }, 300000);
try {
  requireThat(['collect', 'verify-session'].includes(process.argv[2]), 'configuration_invalid');
  const config = rcConfig(JSON.parse(readPrivate('/credentials/config.json').toString()));
  const session = rcSession(encrypted.read('/state/' + (process.argv[2] === 'verify-session' ? 'session-candidate.enc' : 'session.enc'), RC_CONTEXT), config);
  await new Promise<void>(resolve => bridge.listen(18080, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: false, chromiumSandbox: true, proxy: { server: 'http://127.0.0.1:18080' }, timeout: 25000 });
  const context = await browser.newContext({ storageState: session.storageState as unknown as Awaited<ReturnType<BrowserContext['storageState']>>, locale: session.locale, timezoneId: session.timezone, javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
  context.on('response', response => {
    const location = response.headers().location;
    if (response.url().startsWith(RC_ORIGIN + '/') && response.status() >= 300 && response.status() < 400 && location) {
      const u = new URL(location, response.url());
      if (u.origin === RC_ORIGIN && /^\/(?:users\/sign_in|login)(?:\/|$)/.test(u.pathname)) authenticationBlocked = true;
    }
  });
  await context.route('**/*', route => {
    const q = route.request(), u = new URL(q.url());
    if (u.origin === RC_ORIGIN && /\/(?:users\/sign_in|login|user\/auth\/)/.test(u.pathname)) authenticationBlocked = true;
    return rcAllowed(q.url(), q.method(), config) ? route.fallback({ headers: { ...q.headers(), 'cache-control': 'no-cache', pragma: 'no-cache' } }) : route.abort('blockedbyclient');
  });
  const page = await context.newPage(), startedAt = new Date().toISOString();
  await guardPage(context,page,q=>{
    const u=new URL(q.url);
    if(u.origin===RC_ORIGIN&&/\/(?:users\/sign_in|login|user\/auth\/)/.test(u.pathname))authenticationBlocked=true;
    return rcAllowed(q.url,q.method,config);
  });
  const read = async (number: number) => {
    stage = 'inventory';
    let response;
    try { response = await page.goto(rcUrl(config, number), { waitUntil: 'domcontentloaded', timeout: 30000 }); }
    catch(error) { diagnostics.networkFailure=networkFailure(error instanceof Error?error.message:'');throw new Failure(authenticationBlocked ? 'authentication_required' : abort.signal.aborted ? 'collection_cancelled' : 'network_error'); }
    diagnostics.httpStatus=response?.status()??0;
    const failure=readFailure(Number(diagnostics.httpStatus));if(failure)throw new Failure(failure);
    requireThat(response&&!response.fromServiceWorker(), 'source_unavailable');
    requireThat((await response.body()).length <= 8 * 1024 * 1024, 'source_schema_invalid');
    requireThat(page.url() === rcUrl(config, number), 'account_mismatch');
    return page.evaluate(rcDocument);
  };
  const devices = await rcCollect(config, read, abort.signal);
  requireThat(!abort.signal.aborted, 'collection_cancelled'); stage = 'save_state';
  const updated = rcSession({ ...session, capturedAt: new Date().toISOString(), storageState: await context.storageState() }, config);
  const result = rcInventory({ schema: 1, kind: 'rocketcyber_inventory', runId: randomUUID(), accountId: config.accountId, startedAt, finishedAt: new Date().toISOString(), complete: true, devices }, config);
  encrypted.write('/data/inventory.enc', result, RC_RESULT);
  encrypted.write('/state/session.enc', updated, RC_CONTEXT);
  console.log(JSON.stringify({ outcome: 'success', deviceCount: devices.length, complete: true, renewalStatus: 'not_attempted' }));
} catch (error) {
  const failure = abort.signal.aborted ? new Failure('collection_cancelled') : safeFailure(error);
  console.log(JSON.stringify({ outcome: 'failed', code: failure.code, stage,diagnostics:failureDiagnostics({...diagnostics,stage,loginRedirectObserved:authenticationBlocked}) })); process.exitCode = 1;
} finally { clearTimeout(timer); await browser?.close().catch(() => {}); bridge.close(); }
