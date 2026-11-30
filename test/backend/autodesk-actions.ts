import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Control } from '../../src/orchestrator/control.ts';
import type { DB } from '../../src/orchestrator/db.ts';
import type { Settings } from '../../src/orchestrator/config.ts';
import type { Actor } from '../../src/orchestrator/types.ts';
import type { Blobs } from '../../src/session-store/blobs.ts';
import type { runPython } from '../../src/adapters/lenovo.ts';
import { EncryptedFiles } from '../../src/crypto.ts';
import { Actions } from '../../src/orchestrator/actions.ts';
import { Integrations } from '../../src/orchestrator/integrations.ts';
import { cleanup } from '../../src/orchestrator/worker.ts';
import { api } from '../../src/api/server.ts';
import { autodeskAction } from '../../src/adapters/autodesk-action.ts';
import { AD_ACTION, AD_ACTION_CONTEXT, AD_ACTION_RESPONSE } from '../../src/adapters/autodesk-action-contract.ts';
import { BB_ACTION } from '../../src/adapters/bluebeam-action-contract.ts';
import { AD_CONTEXT, AD_RESULT, adCollect } from '../../src/adapters/autodesk-contract.ts';
import type { ADInventory } from '../../src/adapters/autodesk-contract.ts';
import { adFixtureConfig, adFixtureRead, adFixtureRefreshSession, adFixtureUserId } from '../autodesk-fixtures.ts';
import { bbFixtureConfig } from '../bluebeam-fixtures.ts';

interface Context {
  control: Control;
  db: DB;
  config: Settings;
  blobs: Blobs;
  admin: Actor;
  viewer: Actor;
}

const input = { email: 'example-autodesk-action@example.invalid', firstName: 'Example', lastName: 'Person', role: 'user', license: null };
const policyMarker = 'invented-private-policy-shape';
const policyEvidence = () => ({ schema: 1, reads: [{ url: 'https://policy.example.invalid/invented-team', status: 200, text: policyMarker }] });

/** Register against integration.ts's disposable database and shared lifecycle hooks. */
export function registerAutodeskActionTests({ control, db, config, blobs, admin, viewer }: Context) {
  const integrations = new Integrations(control);
  async function withActionApi(fn: (request: (token: string, path: string, value?: unknown) => Promise<Response>) => Promise<void>) {
    const apiConfig = { ...config, users: [] }, server = api(apiConfig, control);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    apiConfig.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      await fn((token, path, value) => fetch(apiConfig.origin + path, { method: value === undefined ? 'GET' : 'POST',
        headers: { Authorization: 'Bearer ' + token, ...(value === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: value === undefined ? undefined : JSON.stringify(value) }));
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  }
  const credential = (owners: string[] | null, grants = ['actions:read', 'actions:write'], workflows = [AD_ACTION]) =>
    integrations.createToken(admin, { label: 'Invented action API credential', ownerIds: owners, permissions: grants, actionWorkflows: workflows });
  async function fixture() {
    const r = await control.create({ tenant: admin.tenant, accountRef: randomUUID(), site: 'autodesk', tier: 'test', label: 'Invented Autodesk action', config: adFixtureConfig });
    const value = adFixtureRefreshSession(3600, 'invented-autodesk-action-' + randomUUID());
    let inventory = await adCollect(adFixtureConfig, async url => adFixtureRead(url), adFixtureUserId, new AbortController().signal);
    const candidate = await control.import(admin, r.id, value);
    await control.enqueue(admin, r.id, 'verify', candidate.id, randomUUID());
    const verification = await control.claim(randomUUID());
    assert.equal(verification?.runtime.id, r.id);
    assert.ok(verification);
    await control.complete(verification.job, value, inventory, { evidence: 'mock_runner', complete: true });
    const mutations: string[] = [];
    let failAfterSubmission = false;
    let failPreflight = false;
    let newUserRole = 'user';
    let defaultAssignments = 0;
    const safety = () => ({ schema: 1, teamId: adFixtureConfig.teamId, email: input.email, checkedAt: new Date().toISOString(),
      classificationMode: 'user_management_based', guest: false, everyoneGroupId: 'invented-everyone-1002',
      defaultAssignmentCount: defaultAssignments, hideMarketingOptIn: false,
      fingerprint: (defaultAssignments ? 'b' : 'a').repeat(64),
      blockers: defaultAssignments ? ['Team default product assignments would grant access to the new user.'] : [] });
    const execute: typeof runPython = async (_root, stage, runtime, job) => {
      assert.equal(runtime.id, r.id);
      const enc = new EncryptedFiles(join(stage, 'credentials/key.pem'));
      // The ordinary collector receives no action permit and remains read-only.
      if (job.kind === 'act') {
        const grant = enc.read(join(stage, 'state/action-input.enc'), AD_ACTION_CONTEXT) as { input: typeof input; until: string; safety: ReturnType<typeof safety> };
        assert.ok(Date.parse(grant.until) > Date.now());
        assert.deepEqual(grant.input, input);
        assert.equal(grant.safety.defaultAssignmentCount, 0);
        mutations.push(grant.input.email);
        inventory = { ...inventory, users: [...inventory.users, {
          id: 'invented-autodesk-added-user', email: grant.input.email, firstName: grant.input.firstName,
          lastName: grant.input.lastName, role: newUserRole, guest: false, synced: false, assignments: []
        }] };
        enc.write(join(stage, 'data/action-response.enc'), { status: 200, text: '{"invented":"autodesk-user-added"}' }, AD_ACTION_RESPONSE);
        if (failAfterSubmission) throw Error('invented transport interruption after submission');
        enc.write(join(stage, 'data/action-result.enc'), { outcome: 'created' }, AD_ACTION_CONTEXT);
      } else if (job.kind === 'action-preflight') {
        const request = enc.read(join(stage, 'state/action-input.enc'), AD_ACTION_CONTEXT) as { input: typeof input };
        assert.deepEqual(request.input, input);
        enc.write(join(stage, 'data/action-policy.enc'), policyEvidence(), AD_ACTION_CONTEXT);
        if (failPreflight) throw Error('source_schema_invalid');
        enc.write(join(stage, 'data/action-safety.enc'), safety(), AD_ACTION_CONTEXT);
      } else {
        assert.equal(job.kind, 'health');
        assert.equal(existsSync(join(stage, 'state/action-input.enc')), false);
      }
      const saved = enc.read(join(stage, 'state/session.enc'), AD_CONTEXT);
      enc.write(join(stage, 'state/session.enc'), saved, AD_CONTEXT);
      enc.write(join(stage, 'data/inventory.enc'), inventory, AD_RESULT);
      return { outcome: 'success' };
    };
    const actions = new Actions(control);
    async function run() {
      const claimed = await control.claim(randomUUID());
      assert.equal(claimed?.runtime.id, r.id);
      assert.ok(claimed);
      const saved = blobs.get(claimed.runtime, claimed.session.blob_id, 'session');
      try {
        const output = await autodeskAction(control, config, claimed.runtime, claimed.job, saved, new AbortController().signal, execute);
        await control.complete(claimed.job, output.session, output.result, output.summary);
        return claimed;
      } catch (error) {
        await control.fail(claimed.job, 'network_error');
        throw error;
      }
    }
    async function preview(key = randomUUID()) {
      const action = await actions.prepare(admin, r.id, AD_ACTION, input, key);
      await run();
      return actions.detail(admin, r.id, action.id);
    }
    return { r, value, actions, run, preview, mutations, inventory: () => inventory,
      users: (users: ADInventory['users']) => { inventory = { ...inventory, users }; },
      defaults: (count: number) => { defaultAssignments = count; },
      failAfterSubmission: (enabled: boolean) => { failAfterSubmission = enabled; },
      failPreflight: (enabled: boolean) => { failPreflight = enabled; },
      newUserRole: (role: string) => { newUserRole = role; } };
  }

  test('Autodesk action previews are scoped, team-bound, immutable and read-only', async () => {
    const f = await fixture();
    for (const actor of [viewer, { ...admin, role: 'operator' as const }, { ...admin, tenant: 'another' }, { ...admin, runtimes: [] as string[] }]) {
      await assert.rejects(f.actions.prepare(actor, f.r.id, AD_ACTION, input, randomUUID()), /forbidden|not_found/);
    }
    const key = randomUUID();
    const queued = await f.actions.prepare(admin, f.r.id, AD_ACTION, input, key);
    assert.equal((await f.actions.prepare(admin, f.r.id, AD_ACTION, input, key)).id, queued.id);
    await assert.rejects(f.actions.prepare(admin, f.r.id, AD_ACTION, { ...input, email: 'other@example.invalid' }, key), /idempotency_conflict/);
    await assert.rejects(control.enqueue(admin, f.r.id, 'action', null, randomUUID()), /invalid_job/);
    await f.run();
    const ready = await f.actions.detail(viewer, f.r.id, queued.id);
    assert.equal(ready.state, 'ready');
    assert.deepEqual(ready.input, input);
    assert.equal((ready.preview as any).operation, 'create');
    assert.equal((ready.preview as any).workflow, AD_ACTION);
    assert.equal((ready.preview as any).teamId, adFixtureConfig.teamId);
    assert.equal((ready.preview as any).teamName, adFixtureConfig.teamName);
    assert.deepEqual(f.mutations, []);
    assert.ok(ready.previewHash);
    assert.ok(!JSON.stringify(ready).includes('invented-autodesk-action-'));
    await assert.rejects(f.actions.confirm(viewer, f.r.id, ready.id, ready.previewHash), /forbidden/);
    await assert.rejects(f.actions.confirm(admin, f.r.id, ready.id, 'changed-preview'), /preview_changed/);
  });

  test('Autodesk and Bluebeam workflows cannot cross runtime providers or accept role/license overrides', async () => {
    const f = await fixture();
    const bb = await control.create({ tenant: admin.tenant, accountRef: randomUUID(), site: 'bluebeam', tier: 'test', label: 'Invented cross-provider action', config: bbFixtureConfig });
    await assert.rejects(f.actions.prepare(admin, f.r.id, BB_ACTION, input, randomUUID()), /action_not_supported|invalid_action/);
    await assert.rejects(f.actions.prepare(admin, bb.id, AD_ACTION, input, randomUUID()), /action_not_supported|invalid_action/);
    for (const changed of [{ ...input, role: 'secondaryadmin' }, { ...input, license: 'EXAMPLE-LICENSE' }, { ...input, teamId: '9999' }]) {
      await assert.rejects(f.actions.prepare(admin, f.r.id, AD_ACTION, changed, randomUUID()), /configuration_invalid/);
    }
    assert.deepEqual((await f.actions.list(viewer, f.r.id)).catalog.map(a => a.id), [AD_ACTION]);
    assert.deepEqual((await f.actions.list(viewer, bb.id)).catalog.map(a => a.id), [BB_ACTION]);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM runtime_actions WHERE runtime_id IN ($1,$2)', [f.r.id, bb.id])).rows[0].n, 0);
  });

  test('Autodesk confirmation creates once and a repeat succeeds with an existing-user notification', async () => {
    const f = await fixture(), preview = await f.preview();
    const confirmed = await f.actions.confirm(admin, f.r.id, preview.id, preview.previewHash);
    assert.equal((await f.actions.confirm(admin, f.r.id, preview.id, preview.previewHash)).jobId, confirmed.jobId);
    await f.run();
    const done = await f.actions.detail(viewer, f.r.id, preview.id);
    assert.equal(done.state, 'succeeded');
    assert.equal((done.result as any).outcome, 'created');
    assert.deepEqual(f.mutations, [input.email]);
    const accepted = await control.inventory(viewer, f.r.id);
    assert.equal(accepted.snapshot?.kind, 'autodesk_inventory');
    assert.ok(accepted.snapshot && 'products' in accepted.snapshot);
    const added = accepted.snapshot.users.find(user => user.email === input.email)!;
    assert.equal(added.role, 'user');
    assert.deepEqual(added.assignments, []);
    assert.equal((await f.actions.confirm(admin, f.r.id, done.id, done.previewHash)).state, 'succeeded');
    const repeat = await f.preview();
    assert.equal((repeat.preview as any).operation, 'already_exists');
    await f.actions.confirm(admin, f.r.id, repeat.id, repeat.previewHash);
    await f.run();
    const repeated = await f.actions.detail(viewer, f.r.id, repeat.id);
    assert.equal(repeated.state, 'succeeded');
    assert.equal((repeated.result as any).outcome, 'already_exists');
    assert.match((repeated.result as any).message, /Completed successfully/);
    assert.deepEqual(f.mutations, [input.email]);
  });

  test('Autodesk expired previews and disabled owners cannot authorize submission', async () => {
    const f = await fixture(), a = await f.preview();
    await db.query("UPDATE runtime_actions SET preview_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [a.id]);
    await assert.rejects(f.actions.confirm(admin, f.r.id, a.id, a.previewHash), /preview_expired/);
    const fresh = await f.preview();
    await control.setState(admin, f.r.id, 'disabled');
    await assert.rejects(f.actions.confirm(admin, f.r.id, fresh.id, fresh.previewHash), /runtime_disabled/);
    assert.deepEqual(f.mutations, []);
  });

  test('Autodesk default product assignments block confirmation of a no-license preview', async () => {
    const f = await fixture();
    f.defaults(1);
    const preview = await f.preview();
    assert.equal(preview.state, 'ready');
    assert.equal((preview.preview as any).canExecute, false);
    assert.ok((preview.preview as any).blockers.length);
    await assert.rejects(f.actions.confirm(admin, f.r.id, preview.id, preview.previewHash), /action_preview_blocked/);
    assert.equal((await db.query('SELECT submitted_at FROM runtime_actions WHERE id=$1', [preview.id])).rows[0].submitted_at, null);
    assert.deepEqual(f.mutations, []);
  });

  test('Autodesk repeats assignment-policy checks before reserving a confirmed submission', async () => {
    const f = await fixture(), preview = await f.preview();
    assert.notEqual((preview.preview as any).canExecute, false);
    f.defaults(1);
    await f.actions.confirm(admin, f.r.id, preview.id, preview.previewHash);
    await assert.rejects(f.run());
    assert.equal((await f.actions.detail(admin, f.r.id, preview.id)).state, 'failed');
    assert.equal((await db.query('SELECT submitted_at FROM runtime_actions WHERE id=$1', [preview.id])).rows[0].submitted_at, null);
    assert.deepEqual(f.mutations, []);
  });

  test('Autodesk failed preflights retain immutable encrypted policy evidence without exposing it publicly', async () => {
    const f = await fixture(), old = await control.runtime(db, f.r.id);
    const action = await f.actions.prepare(admin, f.r.id, AD_ACTION, input, randomUUID());
    f.failPreflight(true);
    await assert.rejects(f.run(), /source_schema_invalid/);
    const row = (await db.query('SELECT policy_blob FROM action_jobs WHERE job_id=$1', [action.jobId])).rows[0];
    assert.ok(row.policy_blob);
    assert.deepEqual(blobs.get(f.r, row.policy_blob, 'result'), policyEvidence());
    assert.ok(!readFileSync(join(config.blobDir, row.policy_blob + '.enc'), 'utf8').includes(policyMarker));
    await f.actions.archivePolicy({ id: action.jobId, runtime_id: f.r.id }, { schema: 1, reads: [{ text: 'invented-later-policy-response' }] });
    assert.equal((await db.query('SELECT policy_blob FROM action_jobs WHERE job_id=$1', [action.jobId])).rows[0].policy_blob, row.policy_blob);
    assert.deepEqual(blobs.get(f.r, row.policy_blob, 'result'), policyEvidence());
    const detail = await f.actions.detail(viewer, f.r.id, action.id);
    assert.equal(detail.state, 'failed');
    assert.equal(detail.submittedAt, null);
    for (const projection of [detail, await f.actions.list(viewer, f.r.id), await control.detail(viewer, f.r.id)]) {
      assert.ok(!JSON.stringify(projection).includes(policyMarker));
      assert.ok(!JSON.stringify(projection).includes(row.policy_blob));
    }
    const retained = await control.runtime(db, f.r.id);
    assert.equal(retained.current_session, old.current_session);
    assert.equal(retained.result_blob, old.result_blob);
    assert.equal(existsSync(join(config.workDir, action.jobId)), false);
    assert.deepEqual(f.mutations, []);
  });

  test('Autodesk policy receipts remain independent across jobs of the same action after a failed submission', async () => {
    const f = await fixture(), preview = await f.preview();
    const first = (await db.query('SELECT policy_blob FROM action_jobs WHERE job_id=$1', [preview.jobId])).rows[0].policy_blob;
    assert.ok(first);
    const execute = await f.actions.confirm(admin, f.r.id, preview.id, preview.previewHash);
    f.failAfterSubmission(true);
    await assert.rejects(f.run());
    const second = (await db.query('SELECT policy_blob FROM action_jobs WHERE job_id=$1', [execute.jobId])).rows[0].policy_blob;
    assert.ok(second);
    assert.notEqual(second, first);
    assert.deepEqual(blobs.get(f.r, first, 'result'), policyEvidence());
    assert.deepEqual(blobs.get(f.r, second, 'result'), policyEvidence());
    const reconcile = await f.actions.reconcile(admin, f.r.id, preview.id);
    const laterEvidence = { schema: 1, reads: [{ url: 'https://policy.example.invalid/later-check', status: 200, text: 'invented-private-later-policy' }] };
    await f.actions.archivePolicy({ id: reconcile.jobId, runtime_id: f.r.id }, laterEvidence);
    const third = (await db.query('SELECT policy_blob FROM action_jobs WHERE job_id=$1', [reconcile.jobId])).rows[0].policy_blob;
    assert.ok(third);
    assert.notEqual(third, second);
    assert.notEqual(third, first);
    assert.deepEqual(blobs.get(f.r, third, 'result'), laterEvidence);
    f.failAfterSubmission(false);
    await f.run();
    const done = await f.actions.detail(viewer, f.r.id, preview.id);
    assert.equal(done.state, 'succeeded');
    for (const privateValue of [policyMarker, 'invented-private-later-policy', first, second, third]) assert.ok(!JSON.stringify(done).includes(privateValue));
    assert.deepEqual(f.mutations, [input.email]);
  });

  test('Autodesk policy archival failure retains staged evidence and its key until orphan recovery succeeds', async () => {
    const f = await fixture(), action = await f.actions.prepare(admin, f.r.id, AD_ACTION, input, randomUUID());
    f.failPreflight(true);
    const original = blobs.put;
    blobs.put = (runtime, id, kind, value) => {
      if (kind === 'result' && JSON.stringify(value).includes(policyMarker)) throw Error('invented-policy-store-unavailable');
      original.call(blobs, runtime, id, kind, value);
    };
    const stage = join(config.workDir, action.jobId);
    try {
      await assert.rejects(f.run(), /invented-policy-store-unavailable/);
      assert.equal(existsSync(join(stage, 'credentials/key.pem')), true);
      assert.equal(existsSync(join(stage, 'data/action-policy.enc')), true);
      await assert.rejects(cleanup(control, config), /invented-policy-store-unavailable/);
      assert.equal(existsSync(join(stage, 'credentials/key.pem')), true);
      assert.equal((await db.query('SELECT policy_blob FROM action_jobs WHERE job_id=$1', [action.jobId])).rows[0].policy_blob, null);
    } finally {
      blobs.put = original;
    }
    await cleanup(control, config);
    assert.equal(existsSync(stage), false);
    const blob = (await db.query('SELECT policy_blob FROM action_jobs WHERE job_id=$1', [action.jobId])).rows[0].policy_blob;
    assert.ok(blob);
    assert.deepEqual(blobs.get(f.r, blob, 'result'), policyEvidence());
    assert.equal((await f.actions.detail(viewer, f.r.id, action.id)).state, 'failed');
    assert.deepEqual(f.mutations, []);
  });

  test('Autodesk existing users keep their current administrator role, assignments and profile', async () => {
    const f = await fixture();
    const existing = { ...f.inventory().users[0], id: 'invented-existing-autodesk-user', email: input.email,
      firstName: 'Existing', lastName: 'Administrator', role: 'secondaryadmin' };
    f.users([...f.inventory().users, existing]);
    const preview = await f.preview();
    assert.equal((preview.preview as any).operation, 'already_exists');
    await f.actions.confirm(admin, f.r.id, preview.id, preview.previewHash);
    await f.run();
    const done = await f.actions.detail(viewer, f.r.id, preview.id);
    assert.equal(done.state, 'succeeded');
    assert.equal((done.result as any).outcome, 'already_exists');
    assert.deepEqual((done.result as any).users, [existing]);
    assert.deepEqual(f.inventory().users.find(user => user.email === input.email), existing);
    assert.deepEqual(f.mutations, []);
  });

  test('Autodesk never creates a user after an existing-user preview loses that membership', async () => {
    const f = await fixture();
    const original = f.inventory().users;
    f.users([...original, { ...original[0], id: 'invented-disappearing-autodesk-user', email: input.email, assignments: [] }]);
    const preview = await f.preview();
    assert.equal((preview.preview as any).operation, 'already_exists');
    f.users(original);
    await f.actions.confirm(admin, f.r.id, preview.id, preview.previewHash);
    await assert.rejects(f.run(), /action_precondition_changed/);
    assert.equal((await f.actions.detail(viewer, f.r.id, preview.id)).state, 'failed');
    assert.deepEqual(f.mutations, []);
  });

  test('Autodesk uncertain submissions preserve accepted state, block writes and reconcile without replay', async () => {
    const f = await fixture(), a = await f.preview(), old = await control.runtime(db, f.r.id);
    await f.actions.confirm(admin, f.r.id, a.id, a.previewHash);
    f.failAfterSubmission(true);
    await assert.rejects(f.run());
    assert.equal((await f.actions.detail(admin, f.r.id, a.id)).state, 'uncertain');
    const retained = await control.runtime(db, f.r.id);
    assert.equal(retained.current_session, old.current_session);
    assert.equal(retained.result_blob, old.result_blob);
    const row = (await db.query('SELECT response_blob FROM runtime_actions WHERE id=$1', [a.id])).rows[0];
    assert.ok(row.response_blob);
    assert.ok(!readFileSync(join(config.blobDir, row.response_blob + '.enc'), 'utf8').includes('autodesk-user-added'));
    const next = await f.preview();
    await assert.rejects(f.actions.confirm(admin, f.r.id, next.id, next.previewHash), /action_resource_busy/);
    f.failAfterSubmission(false);
    await f.actions.reconcile(admin, f.r.id, a.id);
    await f.run();
    const reconciled = await f.actions.detail(viewer, f.r.id, a.id);
    assert.equal(reconciled.state, 'succeeded');
    assert.equal((reconciled.result as any).outcome, 'present');
    assert.deepEqual(f.mutations, [input.email]);
  });

  test('Autodesk postcondition failures remain uncertain when the observed user has an administrator role', async () => {
    const f = await fixture(), a = await f.preview(), old = await control.runtime(db, f.r.id);
    await f.actions.confirm(admin, f.r.id, a.id, a.previewHash);
    f.newUserRole('secondaryadmin');
    await assert.rejects(f.run(), /incomplete_scope/);
    assert.equal((await f.actions.detail(admin, f.r.id, a.id)).state, 'uncertain');
    assert.equal((await control.runtime(db, f.r.id)).result_blob, old.result_blob);
    await f.actions.reconcile(admin, f.r.id, a.id);
    await assert.rejects(f.run(), /incomplete_scope/);
    assert.equal((await f.actions.detail(admin, f.r.id, a.id)).state, 'uncertain');
    assert.deepEqual(f.mutations, [input.email]);
  });

  test('Autodesk lost leases fence mutation permits and late inventory publication', async () => {
    const f = await fixture(), a = await f.preview();
    await f.actions.confirm(admin, f.r.id, a.id, a.previewHash);
    const claimed = await control.claim(randomUUID());
    assert.ok(claimed);
    assert.equal(claimed.runtime.id, f.r.id);
    await f.actions.arm(claimed.job);
    await db.query("UPDATE jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [claimed.job.id]);
    await control.tick();
    assert.equal((await f.actions.detail(admin, f.r.id, a.id)).state, 'uncertain');
    await assert.rejects(f.actions.arm(claimed.job), /stale_publication/);
    await assert.rejects(f.actions.stage(claimed.job, f.inventory(), 'created'), /stale_publication/);
    assert.deepEqual(f.mutations, []);
  });

  test('Autodesk cancellation before submission completes without a write; reserved cancellation remains uncertain', async () => {
    const f = await fixture(), a = await f.preview();
    await f.actions.cancel(admin, f.r.id, a.id);
    await assert.rejects(f.actions.confirm(admin, f.r.id, a.id, a.previewHash), /preview_expired/);
    const next = await f.preview();
    await f.actions.confirm(admin, f.r.id, next.id, next.previewHash);
    const claimed = await control.claim(randomUUID());
    assert.ok(claimed);
    await f.actions.arm(claimed.job);
    await f.actions.cancel(admin, f.r.id, next.id);
    await assert.rejects(f.actions.stage(claimed.job, f.inventory(), 'created'), /stale_publication/);
    await control.fail(claimed.job, 'collection_cancelled');
    assert.equal((await f.actions.detail(admin, f.r.id, next.id)).state, 'uncertain');
    assert.deepEqual(f.mutations, []);
  });

  test('Autodesk API scripts use the same provider-bound preview and confirmation with admin/CSRF restrictions', async () => {
    const f = await fixture(), token = 'invented-autodesk-action-admin', viewerToken = 'invented-autodesk-action-viewer';
    const apiConfig = { ...config, users: [
      { ...admin, tokenHash: createHash('sha256').update(token).digest('hex') },
      { ...viewer, tokenHash: createHash('sha256').update(viewerToken).digest('hex') }
    ] };
    const server = api(apiConfig, control);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    apiConfig.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const login = async (value: string) => {
        const response = await fetch(apiConfig.origin + '/api/login', { method: 'POST', headers: { Origin: apiConfig.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: value }) });
        return { Cookie: response.headers.get('set-cookie')!.split(';')[0], 'X-CSRF-Token': (await response.json()).csrf, Origin: apiConfig.origin, 'Content-Type': 'application/json' };
      };
      const auth = await login(token), readOnly = await login(viewerToken), path = apiConfig.origin + `/api/runtimes/${f.r.id}/actions`;
      const body = { workflow: AD_ACTION, input, idempotencyKey: randomUUID() };
      const post = (url: string, value: unknown, headers = auth) => fetch(url, { method: 'POST', headers, body: JSON.stringify(value) });
      assert.equal((await post(path, body, readOnly)).status, 403);
      assert.equal((await post(path, body, { ...auth, 'X-CSRF-Token': 'changed' })).status, 403);
      assert.equal((await post(path, body, { ...auth, Origin: 'https://other.example.invalid' })).status, 403);
      assert.ok([400, 409].includes((await post(path, { ...body, workflow: BB_ACTION })).status));
      const queued = await post(path, body);
      assert.equal(queued.status, 202);
      const action = await queued.json();
      await f.run();
      const ready = await f.actions.detail(admin, f.r.id, action.id);
      assert.equal((await post(`${path}/${ready.id}/confirm`, { previewHash: ready.previewHash, input: { role: 'primaryadmin' } })).status, 400);
      assert.equal((await post(`${path}/${ready.id}/confirm`, { previewHash: ready.previewHash }, readOnly)).status, 403);
      assert.equal((await post(`${path}/${ready.id}/confirm`, { previewHash: ready.previewHash })).status, 202);
      assert.equal((await post(`${path}/${ready.id}/cancel`, {})).status, 200);
      await control.tick();
      assert.deepEqual(f.mutations, []);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  test('Autodesk bearer API previews, confirms once and returns durable created or existing-user results without portal login', async () => {
    const f = await fixture(), key = await credential([f.r.id]), path = `/api/runtimes/${f.r.id}/actions`;
    await withActionApi(async request => {
      const catalog = await request(key.token, path); assert.equal(catalog.status, 200); assert.equal((await catalog.json()).catalog[0].id, AD_ACTION);
      const body = { workflow: AD_ACTION, input, idempotencyKey: randomUUID() };
      const response = await request(key.token, path, body); assert.equal(response.status, 202); const queued = await response.json();
      assert.equal(queued.state, 'previewing'); assert.equal(queued.previewHash, null);
      assert.equal((await (await request(key.token, path, body)).json()).id, queued.id);
      assert.equal((await request(key.token, path, { ...body, input: { ...input, email: 'changed@example.invalid' } })).status, 409);
      assert.equal((await request(key.token, `${path}/${queued.id}/confirm`, { previewHash: 'unready' })).status, 409);
      await f.run();
      const ready = await (await request(key.token, `${path}/${queued.id}`)).json(); assert.equal(ready.state, 'ready'); assert.equal(ready.preview.canExecute, true); assert.deepEqual(f.mutations, []);
      assert.equal((await request(key.token, `${path}/${ready.id}/confirm`, { previewHash: 'changed' })).status, 409);
      assert.equal((await request(key.token, `${path}/${ready.id}/confirm`, { previewHash: ready.previewHash, input: { role: 'primaryadmin' } })).status, 400);
      const confirmation = await request(key.token, `${path}/${ready.id}/confirm`, { previewHash: ready.previewHash }); assert.equal(confirmation.status, 202); const executing = await confirmation.json();
      const repeated = await request(key.token, `${path}/${ready.id}/confirm`, { previewHash: ready.previewHash }); assert.equal(repeated.status, 202); assert.equal((await repeated.json()).jobId, executing.jobId);
      await f.run(); const result = await (await request(key.token, `${path}/${ready.id}`)).json();
      assert.equal(result.state, 'succeeded'); assert.equal(result.result.outcome, 'created'); assert.equal(result.result.users[0].role, 'user'); assert.deepEqual(result.result.users[0].assignments, []);
      assert.deepEqual(f.mutations, [input.email]); assert.ok(!JSON.stringify(result).includes('policy_blob')); assert.ok(!JSON.stringify(result).includes('response_blob'));
      assert.equal((await request(key.token, `${path}/${ready.id}/confirm`, { previewHash: ready.previewHash })).status, 202);
      assert.equal((await db.query("SELECT count(*)::int AS n FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running')", [f.r.id])).rows[0].n, 0);
      const attribution = (await db.query('SELECT actor,confirmed_by FROM runtime_actions WHERE id=$1', [ready.id])).rows[0];
      assert.equal(attribution.actor, 'integration-' + key.id); assert.equal(attribution.confirmed_by, 'integration-' + key.id);
      const again = await (await request(key.token, path, { ...body, idempotencyKey: randomUUID() })).json(); await f.run();
      const existing = await (await request(key.token, `${path}/${again.id}`)).json(); assert.equal(existing.preview.operation, 'already_exists');
      assert.equal((await request(key.token, `${path}/${again.id}/confirm`, { previewHash: existing.previewHash })).status, 202); await f.run();
      const done = await (await request(key.token, `${path}/${again.id}`)).json(); assert.equal(done.result.outcome, 'already_exists'); assert.match(done.result.message, /already exists/); assert.deepEqual(f.mutations, [input.email]);
    });
  });

  test('action API credentials enforce runtime, tenant, permission and workflow boundaries on every command', async () => {
    const f = await fixture(), other = await fixture(), ready = await f.preview(), path = `/api/runtimes/${f.r.id}/actions`;
    const bb = await control.create({ tenant: admin.tenant, accountRef: randomUUID(), site: 'bluebeam', tier: 'test', label: 'API workflow scope fixture', config: bbFixtureConfig });
    const read = await credential([f.r.id], ['actions:read']), write = await credential([f.r.id]);
    const writeOnly = await credential([f.r.id], ['actions:write']);
    const wrongWorkflow = await credential([f.r.id, bb.id], ['actions:read', 'actions:write'], [BB_ACTION]);
    const otherTenant = await integrations.createToken({ ...admin, tenant: 'another-action-tenant' }, { label: 'Other tenant action fixture', ownerIds: null, permissions: ['actions:read', 'actions:write'], actionWorkflows: [AD_ACTION] });
    const normal = await integrations.createToken(admin, { label: 'Ordinary fixture', ownerIds: [f.r.id] });
    const schedule = await integrations.createToken(admin, { label: 'Schedule-only fixture', ownerIds: [f.r.id], permissions: ['schedules:write'] });
    await withActionApi(async request => {
      const body = { workflow: AD_ACTION, input, idempotencyKey: randomUUID() };
      assert.equal((await request(read.token, `${path}/${ready.id}`)).status, 200);
      assert.equal((await request(writeOnly.token, `${path}/${ready.id}`)).status, 403);
      for (const key of [normal, schedule]) { assert.equal((await request(key.token, path)).status, 403); assert.equal((await request(key.token, path, body)).status, 403); }
      for (const command of ['confirm', 'cancel', 'reconcile']) {
        const value = command === 'confirm' ? { previewHash: ready.previewHash } : {};
        assert.equal((await request(read.token, `${path}/${ready.id}/${command}`, value)).status, 403);
        assert.equal((await request(wrongWorkflow.token, `${path}/${ready.id}/${command}`, value)).status, 403);
        assert.equal((await request(otherTenant.token, `${path}/${ready.id}/${command}`, value)).status, 404);
      }
      const filtered = await (await request(wrongWorkflow.token, path)).json(); assert.deepEqual(filtered.catalog, []); assert.deepEqual(filtered.actions, []);
      assert.equal((await request(wrongWorkflow.token, `${path}/${ready.id}`)).status, 403); assert.equal((await request(wrongWorkflow.token, path, body)).status, 403);
      const bbCatalog = await (await request(wrongWorkflow.token, `/api/runtimes/${bb.id}/actions`)).json(); assert.equal(bbCatalog.catalog[0].id, BB_ACTION);
      assert.equal((await request(write.token, `/api/runtimes/${other.r.id}/actions`)).status, 404);
      assert.equal((await request(write.token, `/api/runtimes/${other.r.id}/actions/${ready.id}`)).status, 404);
      assert.equal((await request(otherTenant.token, path)).status, 404); assert.equal((await request(otherTenant.token, path, body)).status, 404);
      for (const suffix of ['/jobs', '/state', '/sessions', '/session-upload', '/revoke', '/collection-retention']) assert.equal((await request(write.token, `/api/runtimes/${f.r.id}${suffix}`, {})).status, 403);
      assert.equal((await request(write.token, '/api/integrations/tokens', {})).status, 403);
      assert.equal((await request(write.token, path, { ...body, workflow: BB_ACTION })).status, 409);
      assert.equal((await request(read.token, path, body)).status, 403);
      assert.equal((await f.actions.detail(admin, f.r.id, ready.id)).state, 'ready'); assert.deepEqual(f.mutations, []);
    });
  });

  test('action API preserves blocked and expired previews and reconciles an uncertain submission without replay', async () => {
    const f = await fixture(), key = await credential([f.r.id]), path = `/api/runtimes/${f.r.id}/actions`;
    await withActionApi(async request => {
      f.defaults(1); const blocked = await f.preview(); assert.equal((blocked.preview as any).canExecute, false);
      assert.equal((await request(key.token, `${path}/${blocked.id}/confirm`, { previewHash: blocked.previewHash })).status, 409); assert.deepEqual(f.mutations, []);
      f.defaults(0); const expired = await f.preview(); await db.query("UPDATE runtime_actions SET preview_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [expired.id]);
      assert.equal((await request(key.token, `${path}/${expired.id}/confirm`, { previewHash: expired.previewHash })).status, 409);
      const ready = await f.preview(); assert.equal((await request(key.token, `${path}/${ready.id}/confirm`, { previewHash: ready.previewHash })).status, 202);
      f.failAfterSubmission(true); await assert.rejects(f.run());
      const uncertain = await (await request(key.token, `${path}/${ready.id}`)).json(); assert.equal(uncertain.state, 'uncertain'); assert.equal(uncertain.reason, 'network_error');
      assert.equal((await request(key.token, `${path}/${ready.id}/confirm`, { previewHash: ready.previewHash })).status, 409); assert.deepEqual(f.mutations, [input.email]);
      f.failAfterSubmission(false); assert.equal((await request(key.token, `${path}/${ready.id}/reconcile`, {})).status, 202); await f.run();
      const result = await (await request(key.token, `${path}/${ready.id}`)).json(); assert.equal(result.state, 'succeeded'); assert.equal(result.result.outcome, 'present'); assert.deepEqual(f.mutations, [input.email]);
      const cancelled = await (await request(key.token, path, { workflow: AD_ACTION, input, idempotencyKey: randomUUID() })).json();
      assert.equal((await request(key.token, `${path}/${cancelled.id}/cancel`, {})).status, 200); await control.tick();
      assert.equal((await (await request(key.token, `${path}/${cancelled.id}`)).json()).state, 'cancelled');
    });
  });

  test('revoked or expired action API credentials cannot confirm a prepared action', async () => {
    const f = await fixture(), key = await credential([f.r.id]), path = `/api/runtimes/${f.r.id}/actions`;
    await withActionApi(async request => {
      const queued = await (await request(key.token, path, { workflow: AD_ACTION, input, idempotencyKey: randomUUID() })).json(); await f.run();
      const ready = await (await request(key.token, `${path}/${queued.id}`)).json(); await integrations.revokeToken(admin, key.id);
      assert.equal((await request(key.token, `${path}/${ready.id}`)).status, 401); assert.equal((await request(key.token, `${path}/${ready.id}/confirm`, { previewHash: ready.previewHash })).status, 401);
      const expired = await credential([f.r.id]); await db.query("UPDATE integration_tokens SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1", [expired.id]);
      assert.equal((await request(expired.token, `${path}/${ready.id}/confirm`, { previewHash: ready.previewHash })).status, 401);
      assert.equal((await f.actions.detail(admin, f.r.id, ready.id)).state, 'ready'); assert.deepEqual(f.mutations, []);
    });
  });

  test('Autodesk orphan cleanup archives the provider response with its own encryption context', async () => {
    const f = await fixture(), a = await f.preview();
    await f.actions.confirm(admin, f.r.id, a.id, a.previewHash);
    const claimed = await control.claim(randomUUID());
    assert.ok(claimed);
    await f.actions.arm(claimed.job);
    const stage = join(config.workDir, claimed.job.id);
    mkdirSync(stage, { mode: 0o700 });
    mkdirSync(join(stage, 'credentials'), { mode: 0o700 });
    mkdirSync(join(stage, 'data'), { mode: 0o700 });
    writeFileSync(join(stage, 'credentials/key.pem'), readFileSync(config.keyFile), { mode: 0o600 });
    new EncryptedFiles(join(stage, 'credentials/key.pem')).write(join(stage, 'data/action-response.enc'), { status: 200, text: 'invented-private-autodesk-response' }, AD_ACTION_RESPONSE);
    new EncryptedFiles(join(stage, 'credentials/key.pem')).write(join(stage, 'data/action-policy.enc'), policyEvidence(), AD_ACTION_CONTEXT);
    await control.fail(claimed.job, 'network_error');
    await cleanup(control, config);
    assert.equal(existsSync(stage), false);
    const row = (await db.query('SELECT * FROM runtime_actions WHERE id=$1', [a.id])).rows[0];
    assert.equal(row.state, 'uncertain');
    assert.ok(row.response_blob);
    assert.equal((blobs.get(f.r, row.response_blob, 'result') as any).text, 'invented-private-autodesk-response');
    const policyBlob = (await db.query('SELECT policy_blob FROM action_jobs WHERE job_id=$1', [claimed.job.id])).rows[0].policy_blob;
    assert.ok(policyBlob);
    assert.deepEqual(blobs.get(f.r, policyBlob, 'result'), policyEvidence());
    assert.ok(!JSON.stringify(await f.actions.detail(viewer, f.r.id, a.id)).includes('invented-private-autodesk-response'));
    assert.ok(!JSON.stringify(await f.actions.detail(viewer, f.r.id, a.id)).includes(policyMarker));
  });
}
