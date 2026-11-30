import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rcConfig, rcSession, rcPage, rcCollect, rcAllowed, rcUrl, rcInventory, RC_ORIGIN } from '../src/adapters/rocketcyber-contract.ts';
import { rcFixtureConfig as c, rcFixtureSession, rcFixturePage } from './rocketcyber-fixtures.ts';
import { validateCandidate } from '../src/adapters/catalog.ts';
import type { Runtime } from '../src/orchestrator/types.ts';
import { randomUUID } from 'node:crypto';

test('RocketCyber imports exact cookie scope and keeps unknown server expiry separate', () => {
  const s = rcFixtureSession(); assert.deepEqual(rcSession(s, c), s);
  const portable = { format: 'scrapeyy-session', version: 1, createdAt: s.capturedAt, source: { locale: s.locale, timezone: s.timezone }, origins: [RC_ORIGIN], cookies: [{ name: '_console_session', value: 'invented', domain: 'app.rocketcyber.com', hostOnly: true, path: '/', secure: true, httpOnly: true, session: false, expirationDate: 1999999999, sameSite: 'unspecified', partitionKey: null }], storage: [{ origin: RC_ORIGIN, localStorage: [], sessionStorage: [{ name: 'fixture', value: 'example' }] }] };
  const imported = rcSession(portable, c); assert.equal(imported.storageState.cookies[0].domain, 'app.rocketcyber.com'); assert.equal(imported.storageState.cookies[0].expires, 1999999999); assert.equal(imported.storageState.cookies[0].sameSite, undefined); assert.equal(imported.sessionStorage[0].values.fixture, 'example');
  assert.equal(validateCandidate({ site: 'rocketcyber' } as Runtime, c, portable, false).expiresAt, null);
  assert.throws(() => rcConfig({ ...c, url: 'https://evil.invalid' }), /configuration_invalid/);
});
test('RocketCyber rejects foreign, partitioned, duplicate and wrong-account state', () => {
  for (const patch of [
    (s: ReturnType<typeof rcFixtureSession>) => { s.accountId = '99999'; },
    (s: ReturnType<typeof rcFixtureSession>) => { s.storageState.cookies[0].domain = '.evil.invalid'; },
    (s: ReturnType<typeof rcFixtureSession>) => { Object.assign(s.storageState.cookies[0], { partitionKey: 'https://example.invalid' }); },
    (s: ReturnType<typeof rcFixtureSession>) => { s.storageState.origins[0].origin = 'https://one.kaseya.com'; },
    (s: ReturnType<typeof rcFixtureSession>) => { Object.assign(s.storageState.origins[0], { indexedDB: [] }); },
    (s: ReturnType<typeof rcFixtureSession>) => { s.capturedAt = 'invalid'; }
  ]) { const s = rcFixtureSession(); patch(s); assert.throws(() => rcSession(s, c)); }
  const duplicate = rcFixtureSession(); Object.assign(duplicate.storageState.origins[0], { localStorage: [{ name: 'x', value: 'one' }, { name: 'x', value: 'two' }] }); assert.throws(() => rcSession(duplicate, c));
});
test('RocketCyber permits only the exact configured Devices page and bounded pagination', () => {
  assert.equal(rcAllowed(rcUrl(c, 1), 'GET', c), true);
  const url = new URL(rcUrl(c, 1)); url.searchParams.sort(); assert.equal(rcAllowed(url.href, 'GET', c), true);
  for (const [key, value] of [['accountId', '99999'], ['pageSize', '10000'], ['page', '5'], ['config', 'false'], ['userId', '99999'], ['search', 'filtered']]) { const u = new URL(rcUrl(c, 1)); u.searchParams.set(key, value); assert.equal(rcAllowed(u.href, 'GET', c), false); }
  for (const u of [rcUrl(c, 1) + '&page=1', RC_ORIGIN + '/logout', RC_ORIGIN + '/devices/123/delete', rcUrl(c, 1).replace('https:', 'http:'), rcUrl(c, 1).replace('app.rocketcyber.com', 'app.rocketcyber.com.evil.invalid')]) assert.equal(rcAllowed(u, 'GET', c), false);
  for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) assert.equal(rcAllowed(rcUrl(c, 1), method, c), false);
});
test('RocketCyber proves full pagination twice, retains page fields and drops arbitrary details', async () => {
  const calls: number[] = [];
  const rows = await rcCollect(c, async page => { calls.push(page); const d = rcFixturePage(page); if (calls.length > 2) d.metadata.data.forEach(r => { r.connectivity = 'offline'; r.lastConnectedAt = '2026-01-02T00:01:00Z'; }); return d; }, new AbortController().signal);
  assert.deepEqual(calls, [1, 2, 1, 2]); assert.equal(rows.length, 101); assert.equal(rows[0].comments, '<script>invented note</script>'); assert.equal(rows[0].status, 'offline'); assert.equal(rows[0].macAddress, '02:00:00:00:00:01'); assert.equal(rows[0].architecture, '64-bit'); assert.ok(!JSON.stringify(rows).includes('not-persisted'));
  const at = new Date().toISOString(), result = rcInventory({ schema: 1, kind: 'rocketcyber_inventory', runId: randomUUID(), accountId: c.accountId, complete: true, startedAt: at, finishedAt: at, devices: rows, secret: 'not-persisted' }, c);
  assert.ok(!JSON.stringify(result).includes('not-persisted')); assert.equal(result.devices.length, 101);
});
test('RocketCyber rejects wrong hierarchy, mismatched comments, missing/repeated/drifting pages and principal changes', async () => {
  const changes = [
    (d: ReturnType<typeof rcFixturePage>, n: number) => { d.metadata.data[0].accountPath = '1.912345.34567'; },
    (d: ReturnType<typeof rcFixturePage>, n: number) => { d.tableUserId = '99999'; },
    (d: ReturnType<typeof rcFixturePage>, n: number) => { if (n > 1) d.clientIds = ['34567', '45678']; },
    (d: ReturnType<typeof rcFixturePage>, n: number) => { if (n > 1) d.userId = 'b'.repeat(64); },
    (d: ReturnType<typeof rcFixturePage>, n: number) => { d.rows[0].id = 'f'.repeat(32); },
    (d: ReturnType<typeof rcFixturePage>, n: number) => { d.metadata.totalCount++; },
    (d: ReturnType<typeof rcFixturePage>, n: number) => { if (d.metadata.currentPage === 2) { d.metadata.data[0].id = '0'.repeat(31) + '1'; d.rows[0].id = d.metadata.data[0].id; } },
    (d: ReturnType<typeof rcFixturePage>, n: number) => { if (n > 2) d.metadata.data[0].hostname = 'CHANGED'; },
    (d: ReturnType<typeof rcFixturePage>, n: number) => { if (n > 2) d.rows[0].comments = 'changed'; }
  ];
  for (const change of changes) { let n = 0; await assert.rejects(rcCollect(c, async p => { const d = rcFixturePage(p); change(d, ++n); return d; }, new AbortController().signal)); }
  assert.throws(() => rcPage(rcFixturePage(1, 0), c, 1), /incomplete_scope/);
  assert.throws(() => rcPage(rcFixturePage(1), { ...c, maxPages: 1 }, 1), /incomplete_scope/);
  const abort = new AbortController(); abort.abort(); await assert.rejects(rcCollect(c, async () => { throw Error('must not request'); }, abort.signal), /collection_cancelled/);
});
