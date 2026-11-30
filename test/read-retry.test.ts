import {test} from 'node:test';
import assert from 'node:assert/strict';
import {retryRead} from '../src/read-retry.ts';
import {Failure} from '../src/errors.ts';
test('authentication, malformed data and unknown exceptions never retry; cancellation stops backoff',async()=>{
  for(const error of [new Failure('authentication_required'),new Failure('account_mismatch'),new Failure('source_schema_invalid'),new Error('unclassified')]){
    let calls=0;await assert.rejects(retryRead(async()=>{calls++;throw error;},new AbortController().signal));assert.equal(calls,1);
  }
  const abort=new AbortController();let calls=0;
  await assert.rejects(retryRead(async()=>{calls++;abort.abort();throw new Failure('source_unavailable');},abort.signal),/collection_cancelled/);assert.equal(calls,1);
});
