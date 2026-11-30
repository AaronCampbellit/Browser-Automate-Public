import type {Page} from 'playwright';

// The Pro sign-in UI installs its own SSO callback. The generic SDK callback
// refreshes online-token only; it does not refresh the Pro gatekeeper token.
// Use the observed Pro callback and the site's existing Passport sign-in helper.
// Durations come from native account state, never edited cookie expirations.
export async function renewLenovoPro(page:Page) {
  return page.evaluate(async()=>{
    const w=window as unknown as {flash_fe_core_tool?:{
      $Api:{setMTUser:(ok:()=>void,fail:()=>void,cb:(wust:string)=>void)=>void;syncSSO:()=>void;LoginActiveSSO:(seconds:number,username:string,wust:string,cb:()=>void)=>void};
      $passport:{cookie:{shortExpireTime?:string|number;loginName?:string}};
      $http:{post:(url:string,body:Record<string,string>)=>Promise<{status?:number|string}>};
      $util:{$coreMethods:{getRequestPrefix:()=>string}};
    };mt_user?:{option:{realm?:string;cb?:unknown;refreshTokenSuccessCallback?:unknown;refreshTokenFailedCallback?:unknown}}};
    const sdk=w.flash_fe_core_tool,option=w.mt_user?.option;
    if(!sdk||!option||typeof sdk.$Api?.setMTUser!=='function'||typeof sdk.$Api.LoginActiveSSO!=='function'||typeof sdk.$Api.syncSSO!=='function')
      return {available:false,portalRefreshed:false,passportReissued:false,reason:'sso_function_unavailable'};
    const prefix=sdk.$util.$coreMethods.getRequestPrefix(),realm=option.realm;
    if(prefix!=='https://openapi.lenovo.com/us/lenovopro/en'&&prefix!=='/us/lenovopro/en'||realm!=='account.lenovo.com')
      return {available:true,portalRefreshed:false,passportReissued:false,reason:'unexpected_sso_scope'};
    const original={cb:option.cb,ok:option.refreshTokenSuccessCallback,fail:option.refreshTokenFailedCallback};
    return new Promise<{available:boolean;portalRefreshed:boolean;passportReissued:boolean;reason:string}>(resolve=>{
      let finished=false,started=false,portalRefreshed=false,passportReissued=false;
      const finish=(reason:string)=>{if(finished)return;finished=true;clearTimeout(timer);option.cb=original.cb;option.refreshTokenSuccessCallback=original.ok;option.refreshTokenFailedCallback=original.fail;resolve({available:true,portalRefreshed,passportReissued,reason});};
      const timer=setTimeout(()=>finish('no_refresh_response'),30000);
      sdk.$Api.setMTUser(()=>{},()=>finish('native_sso_failed'),async wust=>{
        if(started||finished)return;started=true;
        if(typeof wust!=='string'||!wust||wust.length>100000){finish('native_sso_failed');return;}
        try{
          const account=sdk.$passport.cookie,seconds=Number(account.shortExpireTime),username=account.loginName;
          if(!username||!Number.isSafeInteger(seconds)||seconds<=0||seconds>31*86400){finish('native_signin_inputs_unavailable');return;}
          // Passport's helper calls the observed stAccessLogin endpoint. The Pro
          // callback then trades a native SSO token for the portal's own state.
          await new Promise<void>(done=>sdk.$Api.LoginActiveSSO(seconds,username,wust,done));
          if(finished)return;passportReissued=true;
          const response=await sdk.$http.post(prefix+'/smbPro/refreshSmbToken',{lpsust:wust,realm});
          if(finished)return;
          if(String(response.status)!=='200'){finish('refresh_rejected');return;}
          portalRefreshed=true;finish('native_flow_completed');
        }catch{finish('refresh_rejected');}
      });
      try{sdk.$Api.syncSSO();}catch{finish('native_sso_failed');}
    });
  });
}
