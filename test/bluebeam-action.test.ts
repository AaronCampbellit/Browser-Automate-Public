import{test}from'node:test';import assert from'node:assert/strict';
import{bbCreateUser,bbCreateRequest,bbActionAllowed,bbActionPreview,bbCreated}from'../src/adapters/bluebeam-action-contract.ts';
import{bbCollect,BB_API,BB_TOKEN_URL}from'../src/adapters/bluebeam-contract.ts';
import{bbFixtureConfig as c,bbFixtureUserId,bbFixtureSubject,bbFixtureRead,bbFixtureProfile}from'./bluebeam-fixtures.ts';
const input={email:'Example@Example.invalid',firstName:'Example',lastName:'Person',role:'user',license:null},p=bbCreateUser(input);
const snapshot=()=>bbCollect(c,{userId:bbFixtureUserId,subject:bbFixtureSubject},async(op,after)=>bbFixtureRead(op,after),async()=>bbFixtureProfile(),new AbortController().signal);
test('Bluebeam create-user workflow fixes regular role/no license and normalizes a repeatable email identity',()=>{
 assert.equal(p.email,'example@example.invalid');for(const change of [{role:'org'},{license:'Core'},{email:'other@example.invalid\n'},{firstName:''},{command:'arbitrary'},{email:'https://example.invalid'}])assert.throws(()=>bbCreateUser({...input,...change}));
 const body=bbCreateRequest(c,p);assert.equal(body.variables.addUserInput.adminType,'user');assert.ok(!JSON.stringify(body).includes('serialNumber":'));assert.equal(body.variables.accountId,c.organizationId);
});
test('Bluebeam mutation policy requires the exact confirmed input, reviewed account and an armed execution phase',()=>{
 const body=JSON.stringify(bbCreateRequest(c,p));assert.equal(bbActionAllowed(BB_API,'POST',body,c,p,false),false);assert.equal(bbActionAllowed(BB_API,'POST',body,c,p,true),true);
 for(const modified of [body.replace('user\",','org\",'),body.replace(c.organizationId,'another'),body.replace(p.email,'another@example.invalid'),body.replace('RBAAddUser','OtherMutation')])assert.equal(bbActionAllowed(BB_API,'POST',modified,c,p,true),false);
 assert.equal(bbActionAllowed(BB_TOKEN_URL,'POST',body,c,p,true),false);assert.equal(bbActionAllowed(BB_API+'?x=1','POST',body,c,p,true),false);
});
test('Bluebeam previews use complete verified inventory and preserve existing users of any role/license',async()=>{
 const s=await snapshot();s.region='US_EAST_1';const preview=bbActionPreview(s,p);assert.equal(preview.operation,'create');assert.equal(preview.confirmationRequired,true);assert.match(preview.invitation,/invitation/);
 const existing=bbActionPreview(s,bbCreateUser({...input,email:s.users[0].email}));assert.equal(existing.operation,'already_exists');assert.ok(existing.existing[0].subscription);assert.throws(()=>bbCreated(s,p));
 assert.throws(()=>bbActionPreview({...s,adminRole:'org_partner_view'},p));assert.throws(()=>bbActionPreview({...s,region:'EU_CENTRAL_1'},p));
});
