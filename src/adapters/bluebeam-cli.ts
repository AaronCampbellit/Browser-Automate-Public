import { guardPage } from '../request-guard.ts';
import { chromium } from 'playwright';
import type { Browser, BrowserContext } from 'playwright';
import { createServer, createConnection } from 'node:net';
import { EncryptedFiles } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { Failure, requireThat, safeFailure } from '../errors.ts';
import { retryRead } from '../read-retry.ts';
import { retryAfter } from '../browser.ts';
import { bbConfig, bbSession, bbToken, bbAllowed, bbCollect, bbInventory, bbRequest, BB_CONTEXT, BB_RESULT, BB_ORIGIN, BB_ISSUER, BB_API } from './bluebeam-contract.ts';

const encrypted = new EncryptedFiles('/credentials/key.pem'), abort = new AbortController();
let browser: Browser | undefined, stage = 'browser_start';
const bridge = createServer(client => {
  const upstream = createConnection('/egress/proxy.sock');
  client.on('error', () => upstream.destroy()); upstream.on('error', () => client.destroy()); client.pipe(upstream).pipe(client);
});
const timer = setTimeout(() => { abort.abort(); void browser?.close(); }, 300000);
try {
  requireThat(['collect','verify-session'].includes(process.argv[2]), 'configuration_invalid');
  const c = bbConfig(JSON.parse(readPrivate('/credentials/config.json').toString())), session = bbSession(encrypted.read('/state/' +
    (process.argv[2] === 'verify-session' ? 'session-candidate.enc' : 'session.enc'), BB_CONTEXT), c), auth = bbToken(session);
  requireThat(Date.parse(auth.expiresAt) > Date.now(), 'authentication_required');
  await new Promise<void>(resolve => bridge.listen(18080, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: false, chromiumSandbox: true, proxy: { server: 'http://127.0.0.1:18080' }, timeout: 25000 });
  const context = await browser.newContext({ storageState: session.storageState as unknown as Awaited<ReturnType<BrowserContext['storageState']>>,
    locale: session.locale, timezoneId: session.timezone, javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
  await context.route('**/*', route => {
    const q=route.request(),preflight=q.method()==='OPTIONS'&&[BB_API,BB_ISSUER+'/v1/userinfo'].includes(q.url());
    return preflight||bbAllowed(q.url(),q.method(),q.postData(),c)?route.fallback():route.abort('blockedbyclient');
  });
  const page = await context.newPage(); await guardPage(context,page,q=>q.method==='OPTIONS'&&[BB_API,BB_ISSUER+'/v1/userinfo'].includes(q.url)||bbAllowed(q.url,q.method,q.postData,c)); stage = 'navigation';
  const entry = await page.goto(BB_ORIGIN + '/org-admin/home', { waitUntil: 'domcontentloaded', timeout: 30000 });
  requireThat(entry?.status() === 200 && page.url() === BB_ORIGIN + '/org-admin/home', 'authentication_required');
  const read = (url: string, body?: ReturnType<typeof bbRequest>) => retryRead(async () => {
    requireThat(bbAllowed(url, body?'POST':'GET', body?JSON.stringify(body):null, c), 'configuration_invalid');
    stage = body?Object.entries(body.variables).find(([k])=>k==='after')?'users':'inventory':'identity';
    const response = await page.evaluate(async ({ url, token, body }) => {
      const r = await fetch(url, {method:body?'POST':'GET', headers: { Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json','x-bluebeam-client-id':'org-admin-web'}:{}) },...(body?{body:JSON.stringify(body)}:{}), credentials:'omit',
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(25000) });
      const reader = r.body?.getReader(), parts: Uint8Array[] = []; let length = 0;
      if (reader) while (true) { const { done, value } = await reader.read(); if (done) break; length += value.length;
        if (length > 8 * 1024 * 1024) { await reader.cancel(); throw Error('response_limit'); } parts.push(value); }
      const bytes = new Uint8Array(length); let offset = 0;
      for (const p of parts) { bytes.set(p, offset); offset += p.length; }
      return { status: r.status, text: new TextDecoder().decode(bytes), after: r.headers.get('retry-after') };
    }, { url, token: auth.token, body }).catch(() => { throw new Failure('network_error'); });
    requireThat(![401,403].includes(response.status), 'authentication_required');
    if (response.status === 429) throw new Failure('rate_limited', retryAfter(response.after));
    if (response.status >= 500) throw new Failure('source_unavailable'); requireThat(response.status === 200);
    try { const parsed=JSON.parse(response.text);requireThat(!body||!parsed.errors&&parsed.data,'source_schema_invalid');return body?parsed.data:parsed; } catch { throw new Failure('source_schema_invalid'); }
  }, abort.signal);
  const result = bbInventory(await bbCollect(c, auth, (op,after)=>read(BB_API,bbRequest(c,op,after)),()=>read(BB_ISSUER+'/v1/userinfo'),abort.signal),c);
  stage = 'save_state'; requireThat(!abort.signal.aborted, 'collection_cancelled');
  requireThat(Date.parse(auth.expiresAt) > Date.now(), 'authentication_required');
  const state = await context.storageState();
  // Keep the accepted session scoped to the product origin.
  state.cookies = state.cookies.filter(p => ['.bluebeam.com','app.bluebeam.com','.app.bluebeam.com'].includes(p.domain));
  state.origins = state.origins.filter(p => p.origin === BB_ORIGIN);
  const updated = bbSession({ ...session, capturedAt: new Date().toISOString(), storageState: state }, c);
  encrypted.write('/data/inventory.enc', result, BB_RESULT); encrypted.write('/state/session.enc', updated, BB_CONTEXT);
  console.log(JSON.stringify({outcome:'success',complete:true,userCount:result.users.length,licenseCount:result.licenses.length,assignmentCount:result.users.filter(u=>u.subscription||u.serialNumber).length,renewalCount:result.renewals.length}));
} catch (error) { console.log(JSON.stringify({ outcome: 'failed', code: abort.signal.aborted ? 'collection_cancelled' : safeFailure(error).code, stage })); process.exitCode = 1; }
finally { clearTimeout(timer); await browser?.close().catch(() => {}); bridge.close(); }
