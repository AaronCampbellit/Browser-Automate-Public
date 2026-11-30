import { guardPage } from '../request-guard.ts';
import { chromium } from 'playwright';
import type { Browser, BrowserContext } from 'playwright';
import { createServer, createConnection } from 'node:net';
import { EncryptedFiles } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { Failure, requireThat, safeFailure } from '../errors.ts';
import { object } from '../model.ts';
import { retryRead } from '../read-retry.ts';
import { retryAfter } from '../browser.ts';
import { adConfig, adSession, adToken, adAllowed, adCollect, adInventory, AD_CONTEXT, AD_RESULT, AD_ORIGIN, AD_CATALOG } from './autodesk-contract.ts';
import { adCreateUser, adCreateUrl, adCreateRequest, adActionAllowed, adActionPreview, adMatching, adCreated,
  adReadActionSafety, adSafetyAllowed, adSafety, AD_ACTION_CONTEXT, AD_ACTION_RESPONSE } from './autodesk-action-contract.ts';
import type { ADActionSafety } from './autodesk-action-contract.ts';

const encrypted = new EncryptedFiles('/credentials/key.pem'), abort = new AbortController();
let browser: Browser | undefined, issued = 0, stage = 'browser_start';
const policyReads:{url:string;status:number;text:string;receivedAt:string}[]=[];let policyBytes=0;
const bridge = createServer(client => {
  const upstream = createConnection('/egress/proxy.sock');
  client.on('error', () => upstream.destroy()); upstream.on('error', () => client.destroy()); client.pipe(upstream).pipe(client);
});
const timer = setTimeout(() => { abort.abort(); void browser?.close(); }, 180000);
try {
  const mode = process.argv[2];
  requireThat(mode === 'act' || mode === 'action-preflight', 'configuration_invalid');
  const c = adConfig(JSON.parse(readPrivate('/credentials/config.json').toString())),
    session = adSession(encrypted.read('/state/session.enc', AD_CONTEXT), c), auth = adToken(session),
    grant = object(encrypted.read('/state/action-input.enc', AD_ACTION_CONTEXT)), input = adCreateUser(grant.input);
  requireThat(mode === 'act' ? Object.keys(grant).length === 3 && Object.keys(grant).every(k => ['input','until','safety'].includes(k)) &&
    typeof grant.until === 'string' && Number.isFinite(Date.parse(grant.until)) : Object.keys(grant).length === 1, 'configuration_invalid');
  const confirmedSafety = mode === 'act' ? adSafety(grant.safety, c, input, false) : undefined;
  requireThat(Date.parse(auth.expiresAt) > Date.now() + 30000, 'authentication_required');
  await new Promise<void>(resolve => bridge.listen(18080, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: false, chromiumSandbox: true, proxy: { server: 'http://127.0.0.1:18080' }, timeout: 25000 });
  const context = await browser.newContext({ storageState: session.storageState as unknown as Awaited<ReturnType<BrowserContext['storageState']>>,
    locale: session.locale, timezoneId: session.timezone, javaScriptEnabled: false, serviceWorkers: 'block', acceptDownloads: false });
  let armed = false, groupId: string | undefined, safety: ADActionSafety | undefined;
  const allowedRead = (url: string) => adAllowed(url, 'GET', c, auth.userId) || adSafetyAllowed(url, c, groupId);
  await context.route('**/*', async route => {
    const q = route.request(), url = q.url(), method = q.method();
    if (method === 'OPTIONS') {
      const mutationPreflight = mode === 'act' && armed && !issued && url === adCreateUrl(c) && q.headers()['access-control-request-method'] === 'POST';
      return allowedRead(url) || mutationPreflight ? route.fallback() : route.abort('blockedbyclient');
    }
    if (method === 'GET') return allowedRead(url) ? route.fallback() : route.abort('blockedbyclient');
    if (mode !== 'act' || !adActionAllowed(url, method, q.postData(), c, auth.userId, input, safety, armed)) return route.abort('blockedbyclient');
    if (method !== 'POST' || issued || !armed || abort.signal.aborted || Date.now() >= Date.parse(String(grant.until))) return route.abort('blockedbyclient');
    issued++; armed = false;
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: 25000 }), text = await response.text();
      // Preserve the raw receipt before parsing or postcondition verification. This
      // request is never retried, including when the response cannot be retained.
      encrypted.write('/data/action-response.enc', { status: response.status(), text, receivedAt: new Date().toISOString() }, AD_ACTION_RESPONSE);
      return route.fulfill({ response });
    } catch { return route.abort('blockedbyclient').catch(() => {}); }
  });
  const page = await context.newPage();await guardPage(context,page,(_q,redirected)=>!redirected); stage = 'navigation';
  const entry = await page.goto(AD_ORIGIN + '/uma/user-list/users', { waitUntil: 'domcontentloaded', timeout: 25000 });
  requireThat(entry?.status() === 200 && page.url() === AD_ORIGIN + '/uma/user-list/users', 'authentication_required');
  const fetchOwned = async (url: string, body?: unknown) => page.evaluate(async ({ url, body, token, catalog }) => {
    const response = await fetch(url, { method: body ? 'POST' : 'GET', headers: catalog ? {} : {
      Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), credentials: catalog ? 'omit' : 'include',
      cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(25000) });
    const reader = response.body?.getReader(), parts: Uint8Array[] = []; let length = 0;
    if (reader) while (true) {
      const { done, value } = await reader.read(); if (done) break; length += value.length;
      if (length > 8 * 1024 * 1024) { await reader.cancel(); throw Error('response_limit'); } parts.push(value);
    }
    const bytes = new Uint8Array(length); let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.length; }
    return { status: response.status, text: new TextDecoder().decode(bytes), after: response.headers.get('retry-after') };
  }, { url, body, token: auth.token, catalog: url === AD_CATALOG }).catch(() => { throw new Failure('network_error'); });
  const read = (url: string) => retryRead(async () => {
    requireThat(allowedRead(url), 'configuration_invalid');
    const response = await fetchOwned(url);
    if(stage==='action_safety'){
      policyBytes+=Buffer.byteLength(response.text);requireThat(policyBytes<=16*1024*1024&&policyReads.length<210,'incomplete_scope');
      policyReads.push({url,status:response.status,text:response.text,receivedAt:new Date().toISOString()});
      encrypted.write('/data/action-policy.enc',{schema:1,reads:policyReads},AD_ACTION_CONTEXT);
    }
    requireThat(![401,403].includes(response.status), 'authentication_required');
    if (response.status === 429) throw new Failure('rate_limited', retryAfter(response.after));
    if (response.status >= 500) throw new Failure('source_unavailable');
    requireThat(response.status === 200, 'source_schema_invalid');
    try { return JSON.parse(response.text) as unknown; } catch { throw new Failure('source_schema_invalid'); }
  }, abort.signal);
  const collect = async () => adInventory(await adCollect(c, read, auth.userId, abort.signal), c);
  const readSafety = () => adReadActionSafety(c, input, read, abort.signal, id => {
    // Assignment-intent reads cannot select an arbitrary group from input. The
    // contract binds this ID only after validating the scoped Everyone group.
    requireThat(groupId === undefined || groupId === id, 'incomplete_scope'); groupId = id;
  });
  stage = 'inventory'; const before = await collect(); let inventory = before, outcome: 'created' | 'already_exists' = 'already_exists';
  if (mode === 'action-preflight') {
    stage = 'action_safety'; safety = await readSafety(); adActionPreview(before, input, safety);
    encrypted.write('/data/action-safety.enc', safety, AD_ACTION_CONTEXT);
  } else if (!adMatching(before, input).length) {
    stage = 'action_safety'; safety = await readSafety();
    requireThat(safety.fingerprint === confirmedSafety?.fingerprint && adActionPreview(before, input, safety).canExecute === true, 'incomplete_scope');
    requireThat(Date.now() < Date.parse(String(grant.until)) && !abort.signal.aborted, 'collection_cancelled');
    stage = 'submission'; armed = true;
    const response = await fetchOwned(adCreateUrl(c), adCreateRequest(c, input, auth.userId, safety));
    requireThat(issued === 1, 'incomplete_scope');
    let body: Record<string, unknown>;
    try { body = object(JSON.parse(response.text)); } catch { throw new Failure('source_schema_invalid'); }
    const success = response.status >= 200 && response.status < 300 && typeof body.userId === 'string' && body.userId.length > 0,
      detail = typeof body.detail === 'string' ? body.detail : '', duplicate = !success && response.status === 409 && /already|pending/i.test(detail);
    requireThat(success || duplicate, 'source_schema_invalid'); outcome = duplicate ? 'already_exists' : 'created';
    let verified = false; stage = 'postcondition';
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 1500));
      inventory = await collect();
      if (adMatching(inventory, input).length) {
        if (outcome === 'created') { const user = adCreated(inventory, input); requireThat(user.id === body.userId && user.guest === safety.guest, 'incomplete_scope'); }
        verified = true; break;
      }
    }
    requireThat(verified, 'incomplete_scope');
  } else adActionPreview(before, input);
  stage = 'save_state'; requireThat(!abort.signal.aborted, 'collection_cancelled');
  requireThat(Date.parse(auth.expiresAt) > Date.now(), 'authentication_required');
  const state = await context.storageState();
  state.cookies = state.cookies.filter(cookie => ['.autodesk.com','manage.autodesk.com','.manage.autodesk.com'].includes(cookie.domain));
  state.origins = state.origins.filter(origin => origin.origin === AD_ORIGIN);
  encrypted.write('/data/inventory.enc', inventory, AD_RESULT);
  encrypted.write('/state/session.enc', adSession({ ...session, capturedAt: new Date().toISOString(), storageState: state }, c), AD_CONTEXT);
  if (mode === 'act') encrypted.write('/data/action-result.enc', { outcome }, AD_ACTION_CONTEXT);
  console.log(JSON.stringify({ outcome: 'success', complete: true, actionOutcome: mode === 'act' ? outcome : 'preflight', submissions: issued }));
} catch (error) {
  console.log(JSON.stringify({ outcome: 'failed', code: abort.signal.aborted ? 'collection_cancelled' : safeFailure(error).code, stage, submissions: issued })); process.exitCode = 1;
} finally { clearTimeout(timer); await browser?.close().catch(() => {}); bridge.close(); }
