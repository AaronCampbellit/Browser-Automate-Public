// Only fixed operational labels and bounded numbers may cross the browser boundary.
// Never persist provider bodies, URLs, cookies, headers or exception messages here.
export const stages=['browser_start','navigation','authentication','inventory_request','inventory','final_identity','save_state','identity','catalog','users','products','token_refresh','product_sso'] as const;
export type DiagnosticStage=typeof stages[number];
export function failureDiagnostics(value:unknown):Record<string,string|number|boolean>|null {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const v=value as Record<string,unknown>,out:Record<string,string|number|boolean>={};
  for(const key of ['stage','recoveryStage'])if(stages.includes(v[key] as DiagnosticStage))out[key]=String(v[key]);
  for(const key of ['authenticationHttpStatus','inventoryHttpStatus','httpStatus','recoveryHttpStatus','refreshHttpStatus','identityHttpStatus'])
    if(Number.isInteger(v[key])&&Number(v[key])>=100&&Number(v[key])<=599)out[key]=Number(v[key]);
  if(['retry_scheduled','refresh_unknown','retry_exhausted','sign_in_required','verified'].includes(String(v.recoveryDecision)))out.recoveryDecision=String(v.recoveryDecision);
  if(['timeout','dns','connection','tls','other'].includes(String(v.networkFailure)))out.networkFailure=String(v.networkFailure);
  if(Number.isSafeInteger(v.blockedAuthenticationRequests)&&Number(v.blockedAuthenticationRequests)>=0&&Number(v.blockedAuthenticationRequests)<=10000)
    out.blockedAuthenticationRequests=Number(v.blockedAuthenticationRequests);
  for(const key of ['refreshAttempted','refreshAccepted','credentialCheckpointed','recoveryAttempted','loginRedirectObserved','refreshResponseReceived','refreshResponseSaved','inventoryRequestObserved','browserPageClosed','browserDisconnected'])if(typeof v[key]==='boolean')out[key]=v[key];
  for(const key of ['refreshRequests','blockedRefreshRequests','blockedRequiredRequests'])if(Number.isSafeInteger(v[key])&&Number(v[key])>=0&&Number(v[key])<=10000)out[key]=Number(v[key]);
  for(const key of ['accessRemainingSeconds','refreshRemainingSeconds'])if(Number.isSafeInteger(v[key])&&Math.abs(Number(v[key]))<=315360000)out[key]=Number(v[key]);
  for(const key of ['endpoint','recoveryEndpoint'])if(['entry','profile','team','users','license_pools','catalog','inventory','native_refresh','token','login_status','other'].includes(String(v[key])))out[key]=String(v[key]);
  if(['invalid_grant','invalid_token','invalid_request','invalid_client','unauthorized_client','access_denied','login_required','interaction_required','temporarily_unavailable','server_error'].includes(String(v.providerError)))out.providerError=String(v.providerError);
  return Object.keys(out).length?out:null;
}
export function remainingSeconds(deadline:string):number {
  return Math.max(-315360000,Math.min(315360000,Math.floor((Date.parse(deadline)-Date.now())/1000)));
}
// A permission/CDN denial or a temporary entry-page failure is not proof that a login expired.
export function readFailure(status:number,authenticated=true):'authentication_required'|'permission_denied'|'rate_limited'|'source_unavailable'|'source_schema_invalid'|null {
  if(status===200)return null;
  if(status===401)return authenticated?'authentication_required':'source_unavailable';
  if(status===403)return 'permission_denied';
  if(status===429)return 'rate_limited';
  return status>=500||status===0?'source_unavailable':'source_schema_invalid';
}
export function networkFailure(raw:string):string {
  if(/TIMED_OUT|TIMEOUT/i.test(raw))return 'timeout';
  if(/NAME_NOT_RESOLVED|DNS/i.test(raw))return 'dns';
  if(/CERT|SSL|TLS/i.test(raw))return 'tls';
  if(/CONNECTION|PROXY/i.test(raw))return 'connection';
  return 'other';
}
