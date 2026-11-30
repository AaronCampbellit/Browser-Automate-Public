import { guardPage } from '../request-guard.ts';
import { chromium } from 'playwright';
import type { Browser, BrowserContext } from 'playwright';
import { createServer, createConnection } from 'node:net';
import { EncryptedFiles } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { Failure, requireThat, safeFailure } from '../errors.ts';
import { retryRead } from '../read-retry.ts';
import { retryAfter } from '../browser.ts';
import { failureDiagnostics, readFailure, remainingSeconds, networkFailure } from '../diagnostics.ts';
import { adConfig, adSession, adToken, adAllowed, adCollect, adInventory, AD_CONTEXT, AD_RESULT, AD_ORIGIN, AD_CATALOG } from './autodesk-contract.ts';

const encrypted = new EncryptedFiles('/credentials/key.pem'), abort = new AbortController();
let browser: Browser | undefined, stage = 'browser_start';
const diagnostics:Record<string,unknown>={};
const bridge = createServer(client => {
  const upstream = createConnection('/egress/proxy.sock');
  client.on('error', () => upstream.destroy()); upstream.on('error', () => client.destroy()); client.pipe(upstream).pipe(client);
});
const timer = setTimeout(() => { abort.abort(); void browser?.close(); }, 300000);
try {
  requireThat(['collect','verify-session'].includes(process.argv[2]), 'configuration_invalid');
  const c = adConfig(JSON.parse(readPrivate('/credentials/config.json').toString())), session = adSession(encrypted.read('/state/' +
    (process.argv[2] === 'verify-session' ? 'session-candidate.enc' : 'session.enc'), AD_CONTEXT), c), auth = adToken(session);
  diagnostics.accessRemainingSeconds=remainingSeconds(auth.expiresAt);
  requireThat(Date.parse(auth.expiresAt) > Date.now(), 'authentication_required');
  await new Promise<void>(resolve => bridge.listen(18080, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: false, chromiumSandbox: true, proxy: { server: 'http://127.0.0.1:18080' }, timeout: 25000 });
  const context = await browser.newContext({ storageState: session.storageState as unknown as Awaited<ReturnType<BrowserContext['storageState']>>,
    locale: session.locale, timezoneId: session.timezone, javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
  await context.route('**/*', route => {
    const q = route.request();
    // Browser-generated CORS preflights are limited to the same reviewed read URL.
    return adAllowed(q.url(), q.method() === 'OPTIONS' ? 'GET' : q.method(), c, auth.userId) ? route.fallback() : route.abort('blockedbyclient');
  });
  const page = await context.newPage(); await guardPage(context,page,q=>{
    const u=new URL(q.url);
    if(q.resourceType==='document'&&['https://signin.autodesk.com','https://idp.auth.autodesk.com','https://authn.autodesk.com','https://accounts.autodesk.com'].includes(u.origin))diagnostics.loginRedirectObserved=true;
    return adAllowed(q.url,q.method==='OPTIONS'?'GET':q.method,c,auth.userId);
  }); stage = 'navigation';diagnostics.endpoint='entry';
  const entry = await page.goto(AD_ORIGIN + '/uma/user-list/users', { waitUntil: 'domcontentloaded', timeout: 30000 });
  diagnostics.httpStatus=entry?.status()??0;
  const entryFailure=readFailure(Number(diagnostics.httpStatus));if(entryFailure)throw new Failure(entryFailure);
  requireThat(page.url() === AD_ORIGIN + '/uma/user-list/users', 'source_schema_invalid');
  const read = (url: string) => retryRead(async () => {
    requireThat(adAllowed(url, 'GET', c, auth.userId), 'configuration_invalid');
    stage = url === AD_CATALOG ? 'catalog' : url.includes('/users?') ? 'users' : url.includes('/seatpools?') ? 'products' : 'identity';
    diagnostics.endpoint=url===AD_CATALOG?'catalog':url.includes('/users?')?'users':url.includes('/seatpools?')?'license_pools':url.includes('/team')?'team':'profile';delete diagnostics.httpStatus;
    const response = await page.evaluate(async ({ url, token, catalog }) => {
      const r = await fetch(url, { headers: catalog ? {} : { Authorization: 'Bearer ' + token }, credentials: catalog ? 'omit' : 'include',
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(25000) });
      const reader = r.body?.getReader(), parts: Uint8Array[] = []; let length = 0;
      if (reader) while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length;
        if (length > 8 * 1024 * 1024) { await reader.cancel(); throw Error('response_limit'); } parts.push(value); }
      const bytes = new Uint8Array(length); let offset = 0;
      for (const p of parts) { bytes.set(p, offset); offset += p.length; }
      return { status: r.status, text: new TextDecoder().decode(bytes), after: r.headers.get('retry-after') };
    }, { url, token: auth.token, catalog: url === AD_CATALOG }).catch(() => { throw new Failure('network_error'); });
    diagnostics.httpStatus=response.status;
    const failure=readFailure(response.status,url!==AD_CATALOG);if(failure)throw new Failure(failure,failure==='rate_limited'?retryAfter(response.after):0);
    try { return JSON.parse(response.text) as unknown; } catch { throw new Failure('source_schema_invalid'); }
  }, abort.signal);
  const result = adInventory(await adCollect(c, read, auth.userId, abort.signal), c);
  stage = 'save_state'; requireThat(!abort.signal.aborted, 'collection_cancelled');
  requireThat(Date.parse(auth.expiresAt) > Date.now(), 'authentication_required');
  const state = await context.storageState();
  // API load-balancer cookies are outside the portable Manage session boundary.
  state.cookies = state.cookies.filter(p => ['.autodesk.com','manage.autodesk.com','.manage.autodesk.com'].includes(p.domain));
  state.origins = state.origins.filter(p => p.origin === AD_ORIGIN);
  const updated = adSession({ ...session, capturedAt: new Date().toISOString(), storageState: state }, c);
  encrypted.write('/data/inventory.enc', result, AD_RESULT); encrypted.write('/state/session.enc', updated, AD_CONTEXT);
  console.log(JSON.stringify({ outcome: 'success', complete: true, userCount: result.users.length, productCount: result.products.length,
    assignmentCount: result.users.reduce((n,u) => n + u.assignments.length, 0), unlistedAssignmentPoolCount: result.unlistedAssignmentPools.length }));
} catch (error) {
  if(error instanceof Error&&!(error instanceof Failure))diagnostics.networkFailure=networkFailure(error.message);
  console.log(JSON.stringify({ outcome: 'failed', code: abort.signal.aborted ? 'collection_cancelled' : diagnostics.loginRedirectObserved?'authentication_required':safeFailure(error).code, stage,diagnostics:failureDiagnostics({...diagnostics,stage}) })); process.exitCode = 1;
}
finally { clearTimeout(timer); await browser?.close().catch(() => {}); bridge.close(); }
