// Invented HTML provider, real sandboxed Chromium/CLI, Docker network disabled.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { EncryptedFiles } from '../../src/crypto.ts';
import { RC_CONTEXT, RC_RESULT } from '../../src/adapters/rocketcyber-contract.ts';
import { rcFixturePage } from '../rocketcyber-fixtures.ts';
const mode = process.env.RBA_FIXTURE_MODE, calls = [];
const summaries = [], log = console.log;
console.log = (...args) => { try { const value = JSON.parse(args[0]); if (value.outcome) summaries.push(value); } catch {} log(...args); };
const escape = s => String(s).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
let forbidden = 0;
const launch = chromium.launch.bind(chromium);
chromium.launch = async options => {
  const browser = await launch(options), newContext = browser.newContext.bind(browser);
  browser.newContext = async options => {
    assert.equal(options.javaScriptEnabled, false); const context = await newContext(options);
    await context.route('**/*', route => {
      const q = route.request(), u = new URL(q.url()); if (u.pathname !== '/devices' || q.method() !== 'GET') { forbidden++; return route.abort(); }
      calls.push(Number(u.searchParams.get('page')));
      if (mode === 'expired') return route.fulfill({ status: 302, headers: { location: '/users/sign_in' } });
      const d = rcFixturePage(calls.at(-1));
      if (mode === 'wrong-account') d.metadata.data.forEach(r => { r.accountPath = '1.99999.34567'; });
      if (mode === 'duplicate-page' && calls.at(-1) === 2) { d.metadata.data[0].id = rcFixturePage(1).metadata.data[0].id; d.rows[0].id = d.metadata.data[0].id; }
      if (mode === 'principal-change' && calls.length > 1) d.userId = 'b'.repeat(64);
      const html = `<html><head><meta name="userId" content="${d.userId}"></head><body><div id="client_id">${d.clientIds.join(',')}</div><div id="customResults" data-user="${d.tableUserId}"><div data-search-table-metadata-value="${escape(JSON.stringify(d.metadata))}"></div><table><tbody>${d.rows.map(r => `<tr id="${r.id}"><td class="comments">${escape(r.comments)}</td></tr>`).join('')}</tbody></table></div><script>fetch('/devices/delete',{method:'POST'});window.websiteScriptExecuted=true;</script></body></html>`;
      return route.fulfill({ contentType: 'text/html', body: html, headers: { 'set-cookie': '_console_session=invented-server-cookie; Path=/; Secure; HttpOnly; SameSite=Lax' } });
    }); return context;
  }; return browser;
};
process.argv[2] = 'verify-session'; await import('../../src/adapters/rocketcyber-cli.ts'); assert.equal(forbidden, 0);
if (mode === 'success') {
  assert.equal(process.exitCode, undefined); assert.deepEqual(calls, [1, 2, 1, 2]);
  const crypto = new EncryptedFiles('/credentials/key.pem'), result = crypto.read('/data/inventory.enc', RC_RESULT), s = crypto.read('/state/session.enc', RC_CONTEXT);
  assert.equal(result.devices.length, 101); assert.equal(result.devices[0].comments, '<script>invented note</script>'); assert.equal(s.storageState.cookies.find(c => c.name === '_console_session').value, 'invented-server-cookie');
  assert.ok(!JSON.stringify(result).includes('not-persisted'));
  const restored = await launch({ headless: false, chromiumSandbox: true });
  try {
    const context = await restored.newContext({ storageState: s.storageState });
    const cookies = await context.cookies('https://app.rocketcyber.com/'), cookie = cookies.find(c => c.name === '_console_session');
    assert.equal(cookie.value, 'invented-server-cookie'); assert.equal(cookie.httpOnly, true); assert.equal(cookie.secure, true); assert.equal(cookie.expires, -1); assert.equal(cookie.domain, 'app.rocketcyber.com');
    assert.equal((await context.cookies('https://rocketcyber.com/')).length, 0);
  } finally { await restored.close(); }
} else { assert.equal(process.exitCode, 1); if (mode === 'expired') assert.equal(summaries.at(-1).code, 'authentication_required'); assert.equal(existsSync('/data/inventory.enc'), false); assert.equal(existsSync('/state/session.enc'), false); process.exitCode = 0; }
console.log('PASS: RocketCyber browser fixture ' + mode + '; complete pages, scope verification, encrypted output');
