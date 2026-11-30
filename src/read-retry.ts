import {setTimeout as sleep} from 'node:timers/promises';
import {Failure,retryable} from './errors.ts';

// Only explicitly classified transport/server failures are retried. Authentication,
// account/schema failures and unknown exceptions never become a retry loop.
export async function retryRead<T>(operation:()=>Promise<T>,signal:AbortSignal):Promise<T>{
  for(let attempt=0;;attempt++){
    if(signal.aborted)throw new Failure('collection_cancelled');
    try{return await operation();}
    catch(error){
      if(!(error instanceof Failure)||!retryable(error)||attempt>=2||error.retryAfterMs>10000)throw error;
      try{await sleep(Math.max(error.retryAfterMs,500*2**attempt),undefined,{signal});}
      catch{throw new Failure('collection_cancelled');}
    }
  }
}
