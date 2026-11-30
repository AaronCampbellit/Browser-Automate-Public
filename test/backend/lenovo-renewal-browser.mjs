// Invented native SSO server through Chromium; every request is fulfilled or blocked.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {renewLenovoPro} from '../../src/lenovo-renewal.ts';
import {guardPage} from '../../src/request-guard.ts';
import {allowedRequest} from '../../src/browser.ts';
const account='https://account.lenovo.com',api='https://openapi.lenovo.com',passport='https://passport.lenovo.com';
const browser=await chromium.launch({headless:true,chromiumSandbox:true});
try{
 for(const mode of ['success','no-sso','wrong-scope','rejected']){
  const context=await browser.newContext(),calls=[];
  await context.route('**/*',async route=>{
   const q=route.request(),u=new URL(q.url());
   const headers={'access-control-allow-origin':account,'access-control-allow-credentials':'true','access-control-allow-headers':'content-type','access-control-allow-methods':'GET,POST,OPTIONS'};
   if(q.method()==='OPTIONS')return route.fulfill({status:204,headers});
   if(u.origin===account)return route.fulfill({contentType:'text/html',body:'<html><body>Invented account</body></html>'});
   calls.push(u.pathname);
   const expires=new Date(Date.now()+10800000).toUTCString();
   if(u.origin===passport&&u.pathname==='/glbwebauthnv6/stAccessLogin'){
    assert.equal(u.searchParams.get('state_time'),'10800');assert.equal(u.searchParams.get('wust'),'invented-native-token');
    return route.fulfill({headers:{...headers,'set-cookie':`LPSWUST=invented-passport; Domain=passport.lenovo.com; Path=/; Secure; HttpOnly; Expires=${expires}`},body:'done'});
   }
   if(u.origin===api&&u.pathname==='/us/lenovopro/en/smbPro/refreshSmbToken'){
    assert.deepEqual(q.postDataJSON(),{lpsust:'invented-native-token',realm:'account.lenovo.com'});
    return route.fulfill({headers:{...headers,...(mode==='rejected'?{}:{'set-cookie':`gateKeeper-token=invented-pro; Domain=.lenovo.com; Path=/us/lenovopro; Secure; HttpOnly; Expires=${expires}`})},json:{status:mode==='rejected'?403:200}});
   }
   throw Error('unreviewed_request');
  });
  const page=await context.newPage();
  await guardPage(context,page,q=>allowedRequest(q.url,q.method,q.resourceType),[passport]);
  await page.goto(account+'/us/lenovopro/en/account/order/list.html');
  await page.evaluate(({mode,api,passport})=>{
   window.originalCallback=()=>{};window.mt_user={option:{realm:'account.lenovo.com',cb:window.originalCallback}};
   window.flash_fe_core_tool={
    $passport:{cookie:{loginName:'example@example.invalid',shortExpireTime:10800}},
    $util:{$coreMethods:{getRequestPrefix:()=>mode==='wrong-scope'?'https://unreviewed.example':api+'/us/lenovopro/en'}},
    $http:{post:async(url,body)=>(await fetch(url,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).json()},
    $Api:{setMTUser:(ok,fail,cb)=>{Object.assign(window.mt_user.option,{cb,refreshTokenSuccessCallback:ok,refreshTokenFailedCallback:fail});},syncSSO:()=>{const cb=window.mt_user.option.cb;cb(mode==='no-sso'?'':'invented-native-token');cb(mode==='no-sso'?'':'invented-native-token');},LoginActiveSSO:(seconds,username,wust,done)=>{const frame=document.createElement('iframe');frame.onload=done;frame.src=passport+'/glbwebauthnv6/stAccessLogin?state_time='+seconds+'&wust='+encodeURIComponent(wust);document.body.append(frame);}}
   };
  },{mode,api,passport});
  const result=await renewLenovoPro(page);
  if(mode==='success'){
   assert.equal(result.reason,'native_flow_completed');assert.equal(result.portalRefreshed,true);assert.equal(result.passportReissued,true);
   assert.equal(calls.filter(p=>p.endsWith('refreshSmbToken')).length,1);
   const state=await context.storageState(),cookies=state.cookies;
   assert.ok(cookies.find(c=>c.name==='gateKeeper-token'&&c.httpOnly&&c.secure&&c.expires>Date.now()/1000+10000));
   assert.ok(cookies.find(c=>c.name==='LPSWUST'&&c.httpOnly&&c.secure));
   const restarted=await browser.newContext({storageState:state});assert.equal((await restarted.cookies(account+'/us/lenovopro/en/')).filter(c=>c.name==='gateKeeper-token').length,1);await restarted.close();
   assert.equal(await page.evaluate(()=>window.mt_user.option.cb===window.originalCallback),true);
  }else{assert.equal(result.portalRefreshed,false);assert.notEqual(result.reason,'native_flow_completed');}
  await context.close();console.log('PASS: native Pro renewal browser fixture '+mode);
 }
}finally{await browser.close();}
