import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AD_API, AD_TOKEN_URL, adCollect, adPoolsPath } from '../src/adapters/autodesk-contract.ts';
import { AD_ACTION,adCreateUser,adMatching,adCreated,adActionPreview,adSafety,adReadActionSafety,adCreateRequest,adCreateUrl,adActionAllowed,adSafetyAllowed,adSafetyTeamUrl,adEveryoneUrl,adDefaultAssignmentsUrl,adDomainsUrl } from '../src/adapters/autodesk-action-contract.ts';
import type { ADActionSafety } from '../src/adapters/autodesk-action-contract.ts';
import { adFixtureConfig as c,adFixtureUserId,adFixtureRead } from './autodesk-fixtures.ts';
const input = { email:'Example@Example.invalid',firstName:'Example',lastName:'Person',role:'user',license:null }, p = adCreateUser(input);
const signal = () => new AbortController().signal;
const snapshot = () => adCollect(c,async url=>adFixtureRead(url),adFixtureUserId,signal());
const groupId = 'everyone-example-1002';
const proof = (overrides:Partial<ADActionSafety>={}) => adSafety({schema:1,teamId:c.teamId,email:p.email,checkedAt:new Date().toISOString(),classificationMode:'user_management_based',guest:false,everyoneGroupId:groupId,defaultAssignmentCount:0,hideMarketingOptIn:false,fingerprint:'a'.repeat(64),blockers:[],...overrides},c,p);
function policyRead(mode='user_management_based',domains=['example.invalid'],assignments:unknown[]=[]){
 return async (url:string):Promise<unknown> => {
  if(url===adSafetyTeamUrl(c))return{team:{id:c.teamId,alias:c.teamName,externalUserClassification:mode,private:'discard'}};
  if(url===adEveryoneUrl(c))return{groups:[{oxygenId:groupId,groupType:'everyone',teamId:c.teamId,assignments:[]}],pagination:{limit:1,offset:0,totalResults:1}};
  if(url===adDefaultAssignmentsUrl(groupId))return{data:assignments};
  if(url===AD_API+adPoolsPath(c))return{results:[{pool:{key:'Example#1',type:'EP'},intendedUsage:'commercial'}]};
  if(url.includes('/domains?')){const offset=Number(new URL(url).searchParams.get('offset'));return{results:domains.slice(offset,offset+100).map(name=>({name,private:'discard'})),pagination:{limit:100,offset,totalResults:domains.length,...(offset+100<domains.length?{nextUrl:'https://untrusted.invalid/never-follow'}:{})}};}
  throw Error('unexpected_fixture_read');
 };
}
test('Autodesk create-user contract fixes the role, license, team, sender and six native fields',()=>{
 assert.equal(p.email,'example@example.invalid');for(const change of [{role:'secondaryadmin'},{license:'AutoCAD'},{email:'person@example.invalid\n'},{firstName:''},{script:'arbitrary'}])assert.throws(()=>adCreateUser({...input,...change}));
 const request=adCreateRequest(c,p,adFixtureUserId,proof());assert.deepEqual(request,{firstName:'Example',lastName:'Person',emailId:p.email,returnUrl:'https://manage.autodesk.com',invitedBy:adFixtureUserId,hideMarketingOptIn:false});
 assert.equal(Object.keys(request).length,6);assert.equal(adCreateUrl(c),`${AD_API}/api/v1/apigee/teams/${c.teamId}/users`);
});
test('Autodesk action writes require a fresh safe proof, explicit arming and the exact owned request',()=>{
 const safety=proof(),body=JSON.stringify(adCreateRequest(c,p,adFixtureUserId,safety));
 assert.equal(adActionAllowed(adCreateUrl(c),'POST',body,c,adFixtureUserId,p,safety,false),false);
 assert.equal(adActionAllowed(adCreateUrl(c),'POST',body,c,adFixtureUserId,p,safety,true),true);
 for(const raw of [body.replace(p.email,'other@example.invalid'),body.replace(adFixtureUserId,'OTHER'),body.replace('false','true'),body.replace('"hideMarketingOptIn":false','"role":"secondaryadmin"')])assert.equal(adActionAllowed(adCreateUrl(c),'POST',raw,c,adFixtureUserId,p,safety,true),false);
 for(const url of [adCreateUrl({...c,teamId:'9999'}),adCreateUrl(c)+'?anything=1',AD_TOKEN_URL])assert.equal(adActionAllowed(url,'POST',body,c,adFixtureUserId,p,safety,true),false);
 assert.equal(adActionAllowed(adCreateUrl(c),'POST',body,c,adFixtureUserId,p,null,true),false);
});
test('Autodesk safety receipt validates owner/input/freshness and cannot hide known default assignments',()=>{
 for(const changed of [{teamId:'9999'},{email:'other@example.invalid'},{fingerprint:'wrong'},{extra:true},{classificationMode:'unknown'},{classificationMode:'user_management_based',guest:true},{checkedAt:new Date(Date.now()-301000).toISOString()},{defaultAssignmentCount:1},{blockers:['unexpected']}])assert.throws(()=>adSafety({...proof(),...changed},c,p));
 const old=proof();old.checkedAt=new Date(Date.now()-600000).toISOString();assert.equal(adSafety(old,c,p,false).fingerprint,old.fingerprint);
 const blocked=proof({defaultAssignmentCount:1,blockers:['Team default product assignments would grant access to the new user.']});assert.throws(()=>adCreateRequest(c,p,adFixtureUserId,blocked));
});
test('Autodesk safety route policy binds team and verified everyone group and never follows returned URLs',()=>{
 for(const url of [adSafetyTeamUrl(c),adEveryoneUrl(c),adDomainsUrl(c,0),adDomainsUrl(c,9),AD_API+adPoolsPath(c)])assert.equal(adSafetyAllowed(url,c),true);
 assert.equal(adSafetyAllowed(adDefaultAssignmentsUrl(groupId),c),false);assert.equal(adSafetyAllowed(adDefaultAssignmentsUrl(groupId),c,groupId),true);
 for(const url of [adDefaultAssignmentsUrl('another-group'),adDomainsUrl(c,0)+'&extra=1',adDomainsUrl(c,0).replace('offset=0','offset=1'),adDomainsUrl(c,0).replace('offset=0','offset=1000'),adEveryoneUrl({...c,teamId:'9999'}),'https://untrusted.invalid/next'])assert.equal(adSafetyAllowed(url,c,groupId),false);
});
test('Autodesk safety producer verifies native raw shapes, complete domain pages and separate external classification',async()=>{
 let bound='',requests:string[]=[];const fixture=policyRead('domain_based',Array.from({length:101},(_,i)=>`domain${i}.invalid`));
 const safety=await adReadActionSafety(c,p,async url=>{requests.push(url);if(url.includes('/assignintent'))assert.equal(bound,groupId);return fixture(url);},signal(),id=>{bound=id;});
 assert.equal(safety.guest,true);assert.equal(safety.classificationMode,'domain_based');assert.equal(safety.defaultAssignmentCount,0);assert.equal(safety.blockers.length,0);assert.match(safety.fingerprint,/^[a-f0-9]{64}$/);assert.ok(requests.includes(adDomainsUrl(c,1)));assert.ok(requests.every(url=>!url.includes('untrusted')));
 const member=await adReadActionSafety(c,p,policyRead('domain_based',['EXAMPLE.INVALID']),signal());assert.equal(member.guest,false);
 const standard=await adReadActionSafety(c,p,policyRead(),signal());assert.equal(standard.guest,false);assert.notEqual(standard.fingerprint,member.fingerprint);
});
test('Autodesk safety producer blocks any default grant, tracks policy changes and student invitation behavior',async()=>{
 const a=await adReadActionSafety(c,p,policyRead(),signal());const b=await adReadActionSafety(c,p,policyRead('user_management_based',[],[{pool:{key:'Example',type:'EP'},features:{},disabled:true}]),signal());
 assert.equal(b.defaultAssignmentCount,1);assert.equal(b.blockers.length,1);assert.notEqual(a.fingerprint,b.fingerprint);
 const native=policyRead();const student=await adReadActionSafety(c,p,async url=>url===AD_API+adPoolsPath(c)?{results:[{pool:{key:'Example',type:'EP'},intendedUsage:'Educational Institution'}]}:native(url),signal());assert.equal(student.hideMarketingOptIn,true);assert.notEqual(student.fingerprint,a.fingerprint);
});
test('Autodesk safety producer rejects unknown, cross-team, truncated, duplicate, changing and cancelled proofs',async()=>{
 const native=policyRead('domain_based',['example.invalid']);for(const change of [
  {url:adSafetyTeamUrl(c),value:{team:{id:'9999',externalUserClassification:'user_management_based'}}},
  {url:adSafetyTeamUrl(c),value:{team:{id:c.teamId,externalUserClassification:'unknown'}}},
  {url:adEveryoneUrl(c),value:{groups:[],pagination:{limit:1,offset:0,totalResults:0}}},
  {url:adEveryoneUrl(c),value:{groups:[{oxygenId:groupId,groupType:'basic'}],pagination:{limit:1,offset:0,totalResults:1}}},
  {url:adDefaultAssignmentsUrl(groupId),value:{}},
  {url:adDomainsUrl(c,0),value:{results:[],pagination:{limit:100,offset:0,totalResults:1}}},
  {url:adDomainsUrl(c,0),value:{results:[{name:'example.invalid'},{name:'EXAMPLE.INVALID'}],pagination:{limit:100,offset:0,totalResults:2}}}
 ])await assert.rejects(adReadActionSafety(c,p,async url=>url===change.url?change.value:native(url),signal()));
 let teamReads=0;await assert.rejects(adReadActionSafety(c,p,async url=>url===adSafetyTeamUrl(c)&&++teamReads===2?{team:{id:c.teamId,externalUserClassification:'user_management_based'}}:native(url),signal()));
 const abort=new AbortController();await assert.rejects(adReadActionSafety(c,p,async url=>{abort.abort();return native(url);},abort.signal),{code:'collection_cancelled'});
});
test('Autodesk preview preserves existing users; absent-user confirmation needs safety, creation checks no admin or assignment',async()=>{
 const s=await snapshot(),missing=adActionPreview(s,p);assert.equal(missing.workflow,AD_ACTION);assert.equal(missing.canExecute,false);assert.equal(missing.safety,null);assert.equal(missing.operation,'create');
 const ready=adActionPreview(s,p,proof());assert.equal(ready.canExecute,true);assert.equal(ready.confirmationRequired,true);assert.equal(ready.organizationId,c.teamId);assert.match(ready.classification,/Standard user/);
 const existingInput=adCreateUser({...input,email:s.users[0].email}),existing=adActionPreview(s,existingInput);assert.equal(existing.operation,'already_exists');assert.equal(existing.canExecute,true);assert.ok(existing.existing[0].assignments.length);assert.equal(adMatching(s,existingInput).length,1);
 assert.throws(()=>adActionPreview({...s,adminRole:'ssoadmin'},p));assert.throws(()=>adCreated(s,p));
 const added={id:'new-user',email:p.email,firstName:'Provider',lastName:'Observed',role:'user',guest:true,synced:false,assignments:[]};s.users.push(added);assert.equal(adCreated(s,p).guest,true);
 added.role='secondaryadmin';assert.throws(()=>adCreated(s,p));added.role='user';s.users.push({...added,id:'duplicate'});assert.throws(()=>adCreated(s,p));
});

test('Autodesk policy accepts each published team envelope while rejecting ambiguous or conflicting scope',async()=>{
 const native=policyRead();
 for(const value of [{team:{Id:c.teamId,externalUserClassification:'user_management_based'}},{tenant:{oxygenId:c.teamId,alias:c.teamName,externalUserClassification:'user_management_based'}}]){
  const s=await adReadActionSafety(c,p,async url=>url===adSafetyTeamUrl(c)?value:native(url),signal());assert.equal(s.classificationMode,'user_management_based');assert.equal(s.guest,false);
 }
 for(const value of [{},{team:{id:c.teamId,externalUserClassification:'user_management_based'},tenant:{oxygenId:c.teamId,externalUserClassification:'user_management_based'}},
  {team:{id:c.teamId,Id:'9999',externalUserClassification:'user_management_based'}},{tenant:{oxygenId:c.teamId,id:'9999',externalUserClassification:'user_management_based'}},
  {tenant:{oxygenId:'9999',externalUserClassification:'user_management_based'}},{tenant:{oxygenId:c.teamId,alias:'Other team',externalUserClassification:'user_management_based'}},
  {tenant:{oxygenId:c.teamId,externalUserClassification:'unknown'}},{team:{oxygenId:c.teamId,externalUserClassification:'user_management_based'}}])
  await assert.rejects(adReadActionSafety(c,p,async url=>url===adSafetyTeamUrl(c)?value:native(url),signal()));
});
