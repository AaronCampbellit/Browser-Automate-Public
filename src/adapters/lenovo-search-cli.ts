import { EncryptedFiles, SESSION_CONTEXT } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { parseConfig } from '../config.ts';
import { validateSession } from '../session.ts';
import { LenovoBrowser } from '../browser.ts';
import { requireThat, safeFailure } from '../errors.ts';
import { searchInput, searchCatalog, SEARCH_CONTEXT } from './lenovo-search-contract.ts';
let browser:LenovoBrowser|undefined;const abort=new AbortController();
const cancel=()=>{abort.abort();void browser?.close();};process.once('SIGTERM',cancel);process.once('SIGINT',cancel);
const timer=setTimeout(cancel,180000);
try {
 requireThat(process.argv[2]==='search'&&process.argv.length===3,'configuration_invalid');
 const enc=new EncryptedFiles('/credentials/key.pem'),config=parseConfig(JSON.parse(readPrivate('/credentials/config.json').toString()));
 const session=validateSession(enc.read('/state/session.enc',SESSION_CONTEXT),config.customerId),input=searchInput(enc.read('/state/search-input.enc',SEARCH_CONTEXT));
 browser=await LenovoBrowser.open(session,40,true);
 const result=await searchCatalog(input,await browser.catalogReader(),abort.signal);
 enc.write('/data/search-result.enc',result,SEARCH_CONTEXT);
 console.log(JSON.stringify({outcome:'success',complete:true,matched:result.devices.length}));
}catch(e){console.log(JSON.stringify({outcome:'failed',code:safeFailure(e).code}));process.exitCode=1;}
finally{clearTimeout(timer);await browser?.close();}
