import type { Page } from 'playwright';

// Runs on the operator-approved browser bridge. No navigation, sign-in or
// whole-profile export. Only the selected tab's origin and scoped cookies.
// Keep this function self-contained: it is serialized onto the source device.
export async function captureSelectedSession(page:Page,provider:'kaseyaone'|'rocketcyber'|'threatlocker',binding:string,publicKeyBase64:string,context:string){
  let plain:Buffer<ArrayBuffer>|undefined,raw:ArrayBuffer|undefined;
  try{
    const sources={kaseyaone:'https://one.kaseya.com',rocketcyber:'https://app.rocketcyber.com',threatlocker:'https://portal.threatlocker.com'};
    const origins={kaseyaone:[sources.kaseyaone,'https://portal-api.one.kaseya.com'],rocketcyber:[sources.rocketcyber],threatlocker:[sources.threatlocker,'https://portalapi.c.threatlocker.com']};
    const domains={kaseyaone:['one.kaseya.com','.one.kaseya.com','portal-api.one.kaseya.com','.portal-api.one.kaseya.com'],rocketcyber:['app.rocketcyber.com','.app.rocketcyber.com','.rocketcyber.com'],threatlocker:['threatlocker.com','.threatlocker.com','portal.threatlocker.com','.portal.threatlocker.com','portalapi.c.threatlocker.com','.portalapi.c.threatlocker.com']};
    const origin=new URL(page.url()).origin;
    if(origin!==sources[provider])return {ok:false,code:'select_provider_tab'};
    const storage=await page.evaluate(()=>({origin:location.origin,
      localStorage:Object.keys(localStorage).map(name=>({name,value:localStorage.getItem(name)!})),
      values:Object.fromEntries(Object.keys(sessionStorage).map(name=>[name,sessionStorage.getItem(name)!])),
      locale:navigator.language,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      login:!!document.querySelector('input[type="password"]')}));
    if(storage.origin!==origin||storage.login)return {ok:false,code:'attended_sign_in_required'};
    const cookies=(await page.context().cookies(origins[provider])).filter(c=>domains[provider].includes(c.domain));
    // Preserve exactly what the browser issued; partitioned state has no reviewed importer.
    if(cookies.some(c=>'partitionKey' in c))return {ok:false,code:'unsupported_storage'};
    const capturedAt=new Date().toISOString();
    const session={schema:1,capturedAt,locale:storage.locale,timezone:storage.timezone,
      storageState:{cookies,origins:[{origin,localStorage:storage.localStorage}]},
      sessionStorage:[{origin,values:storage.values}],
      ...(provider==='rocketcyber'?{accountId:binding}:provider==='threatlocker'?{organizationId:binding}:{})};
    plain=Buffer.from(JSON.stringify(session));if(plain.length>2*1024*1024)return {ok:false,code:'source_state_too_large'};
    const wrapping=await crypto.subtle.importKey('spki',Buffer.from(publicKeyBase64,'base64'),{name:'RSA-OAEP',hash:'SHA-256'},false,['encrypt']);
    const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt']),iv=crypto.getRandomValues(new Uint8Array(12));
    const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:Buffer.from(context)},key,plain);
    raw=await crypto.subtle.exportKey('raw',key);const wrapped=await crypto.subtle.encrypt({name:'RSA-OAEP'},wrapping,raw);
    return {ok:true,encryptedAtSource:true,envelope:{schema:1,algorithm:'RSA-OAEP-SHA256+A256GCM',context,
      iv:Buffer.from(iv).toString('base64'),ciphertext:Buffer.from(encrypted).toString('base64'),wrappedKey:Buffer.from(wrapped).toString('base64')}};
  }catch{return {ok:false,code:'source_capture_failed'};}
  finally{plain?.fill(0);if(raw)new Uint8Array(raw).fill(0);}
}
