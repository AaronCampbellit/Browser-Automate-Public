import {object} from '../model.ts';
import {K1Policy,K1_UI,K1_API} from './kaseyaone-contract.ts';
import {edrConfig} from './infocyte-contract.ts';
import type {EDRConfig} from './infocyte-contract.ts';
export class EDRK1Policy extends K1Policy{
  edr:EDRConfig;code:string|null=null;exchanged=false;
  constructor(config:unknown){super();this.edr=edrConfig(config);}
  override allow(raw:string,method:string,type:string,body:string|null=null):boolean{
    try{
      const u=new URL(raw);if(u.protocol!=='https:'||u.username||u.password||u.hash)return false;
      if(u.origin===K1_UI&&u.pathname==='/connect/authorize'){
        const p=Object.fromEntries(u.searchParams);
        if(method!=='GET'||this.authorization||Object.keys(p).sort().join(',')!=='client_id,redirect_uri,response_type,scope,state'||[...u.searchParams].length!==5||p.redirect_uri!==this.edr.origin+'/k1callback'||p.response_type!=='code'||p.scope!=='profile openid'||!p.state||p.state.length>2000||!/^[a-zA-Z0-9_-]{1,200}$/.test(p.client_id))return false;
        this.authorization=p;return true;
      }
      if(u.origin===K1_API&&u.pathname==='/api/v1/connect/authorize'&&method==='POST'){
        const v=object(JSON.parse(body??'')),a=this.authorization;
        if(!a||this.authorized||u.search||Object.keys(v).sort().join(',')!=='clientId,nonce,productTenantMappingId,redirectUri,responseMode,responseType,scope,state'||v.clientId!==a.client_id||v.redirectUri!==a.redirect_uri||v.responseType!=='code'||v.scope!==a.scope||v.state!==a.state||![null,'query'].includes(v.responseMode as null|string)||!(v.nonce===null||typeof v.nonce==='string'&&v.nonce.length<=2000)||typeof v.productTenantMappingId!=='string'||v.productTenantMappingId.length>200)return false;
        this.authorized=true;return true;
      }
      if(u.origin===this.edr.origin){
        if(u.pathname==='/k1callback'){
          const p=Object.fromEntries(u.searchParams),keys=Object.keys(p).sort().join(',');
          const valid=method==='GET'&&type==='document'&&this.authorized&&!this.callback&&['code,state','code,error,state'].includes(keys)&&[...u.searchParams].length===Object.keys(p).length&&!p.error&&p.state===this.authorization?.state&&typeof p.code==='string'&&p.code.length>0&&p.code.length<16000;
          this.callbackProblem=valid?'none':'state_mismatch';if(!valid)return false;this.callback=true;this.code=p.code;return true;
        }
        if(u.pathname==='/api/users/login'){
          if(method!=='POST'||u.search||!this.callback||this.exchanged)return false;
          const v=object(JSON.parse(body??''));if(Object.keys(v).sort().join(',')!=='code,origin,state'||v.origin!=='k1'||v.state!==this.authorization?.state||v.code!==this.code)return false;
          this.exchanged=true;return true;
        }
        if(method!=='GET')return false;
        if(['/api/authentication/settings','/api/users/me'].includes(u.pathname))return !u.search;
        if(type==='document'&&['/','/login','/dashboard','/organizations/devices'].includes(u.pathname))return !u.search;
        if(type==='stylesheet'&&/^\/css\/[a-zA-Z0-9_.-]+\.css$/.test(u.pathname))return !u.search;
        return !u.search&&['script','stylesheet','font','image'].includes(type)&&/^\/(?:chunks\/)?[a-zA-Z0-9_.-]+\.(?:js|css|woff2?|ttf|svg|png|ico)$/.test(u.pathname);
      }
      return super.allow(raw,method,type,body);
    }catch{return false;}
  }
}
