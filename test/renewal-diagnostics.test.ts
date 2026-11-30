import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {failureDiagnostics,readFailure} from '../src/diagnostics.ts';
import {runPython} from '../src/adapters/lenovo.ts';
import {ControlError} from '../src/orchestrator/types.ts';
import {k1Diagnostics} from '../src/adapters/kaseyaone-contract.ts';

test('renewal diagnostics retain bounded decisions without credentials, URLs or provider exception text',()=>{
 const d=failureDiagnostics({stage:'token_refresh',endpoint:'token',refreshAttempted:true,refreshHttpStatus:400,providerError:'invalid_grant',credentialCheckpointed:false,
  accessRemainingSeconds:-10,token:'invented-secret',url:'https://example.invalid/private',exception:'invented-secret',blockedRequiredRequests:10001});
 assert.deepEqual(d,{stage:'token_refresh',refreshHttpStatus:400,refreshAttempted:true,credentialCheckpointed:false,accessRemainingSeconds:-10,endpoint:'token',providerError:'invalid_grant'});
 assert.equal(failureDiagnostics({providerError:'invented-secret',stage:'invented-secret',refreshHttpStatus:999,refreshAttempted:'invented-secret'}),null);
 const k=k1Diagnostics({stage:'identity',blocked:{},refreshAttempted:false,blockedRefreshRequests:1,identityHttpStatus:401,refreshToken:'invented-secret'});
 assert.equal(k.refreshAttempted,false);assert.equal(k.blockedRefreshRequests,1);assert.equal(k.identityHttpStatus,401);assert.ok(!JSON.stringify(k).includes('invented-secret'));
});
test('collection authentication, permission denial, catalog failure and server outage remain distinct',()=>{
 assert.equal(readFailure(401),'authentication_required');assert.equal(readFailure(401,false),'source_unavailable');
 assert.equal(readFailure(403),'permission_denied');assert.equal(readFailure(503),'source_unavailable');assert.equal(readFailure(429),'rate_limited');assert.equal(readFailure(200),null);
});
test('the actual runner retains the failed browser stage while projecting diagnostics',async()=>{
 const root=mkdtempSync(join(tmpdir(),'rba-diagnostic-'));
 try{writeFileSync(join(root,'run-isolated.py'),`import json\nprint(json.dumps({'outcome':'failed','code':'authentication_required','stage':'identity','diagnostics':{'httpStatus':401,'token':'invented-secret'}}))\nraise SystemExit(1)\n`);
  await assert.rejects(runPython(root,root,{id:'invented',site:'autodesk'},{id:'invented',kind:'health'},new AbortController().signal),e=>{
   assert.ok(e instanceof ControlError);assert.deepEqual(e.diagnostics,{stage:'identity',httpStatus:401});return true;
  });
 }finally{rmSync(root,{recursive:true,force:true});}
});
