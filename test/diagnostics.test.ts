import {test} from 'node:test';
import assert from 'node:assert/strict';
import {failureDiagnostics,networkFailure} from '../src/diagnostics.ts';

test('failure diagnostics distinguish missing responses, rejected authentication and transport without provider data',()=>{
  assert.deepEqual(failureDiagnostics({stage:'authentication',authenticationHttpStatus:403,cookie:'private',url:'https://private.example',body:{secret:'private'},exception:'private'}),{stage:'authentication',authenticationHttpStatus:403});
  assert.deepEqual(failureDiagnostics({stage:'inventory_request',blockedAuthenticationRequests:1}),{stage:'inventory_request',blockedAuthenticationRequests:1});
  assert.equal(failureDiagnostics({stage:'private',networkFailure:'private',authenticationHttpStatus:'private',inventoryHttpStatus:999,blockedAuthenticationRequests:-1}),null);
  assert.deepEqual(failureDiagnostics({stage:'navigation',networkFailure:networkFailure('net::ERR_TIMED_OUT at https://private.example')}),{stage:'navigation',networkFailure:'timeout'});
});
