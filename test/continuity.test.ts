import {test} from 'node:test';
import assert from 'node:assert/strict';
import {continuityDecision} from '../src/orchestrator/continuity.ts';
import type {Trial} from '../src/orchestrator/continuity.ts';
const start=new Date('2026-01-01T00:00:00Z');
const trial=(hours=24):Trial=>({id:'trial',runtime_id:'runtime',status:'running',adapter_version:'fixture@1',target_hours:hours,started_at:start,target_at:new Date(+start+hours*3600000),hard_stop_at:new Date(+start+hours*3600000+900000),last_success_at:start,expected_session:'session-1',successful_checks:0,max_gap_seconds:0,gap_limit_seconds:900});
const job=(t:Trial,startedAt:Date)=>({kind:'health' as const,workflow_version:'fixture@1',expected_current:t.expected_session,session_id:t.expected_session,started_at:startedAt});
const proof={evidence:'live_isolated',complete:true,renewalStatus:'unchanged'};
test('24h, 72h and seven-day access pass without requiring cookie extension or a renewal workflow',()=>{
  for(const hours of [24,72,168]){
    let t=trial(hours);
    for(let minute=5;minute<=hours*60;minute+=5){
      const started=new Date(+start+minute*60000),now=new Date(+started+1000);
      const d=continuityDecision(t,job(t,started),proof,now);
      assert.equal(d.status,minute===hours*60?'passed':'running');
      t={...t,last_success_at:now,expected_session:`session-${minute}`,successful_checks:t.successful_checks+1};
    }
  }
});
test('changed token dates or a read finishing after the target do not substitute for a post-target read',()=>{
  const t=trial();t.last_success_at=new Date(+t.target_at-60000);
  assert.equal(continuityDecision(t,job(t,new Date(+t.target_at-1000)),{...proof,renewalStatus:'full'},new Date(+t.target_at+1000)).status,'running');
  assert.equal(continuityDecision(t,job(t,t.target_at),{...proof,complete:false},new Date(+t.target_at+1000)).status,'inconclusive');
});
test('a restart gap, late proof or backwards clock is inconclusive, not an authentication failure or pass',()=>{
  const t=trial();
  assert.equal(continuityDecision(t,job(t,start),proof,new Date(+start+901000)).reason,'observation_gap');
  t.last_success_at=t.target_at;
  assert.equal(continuityDecision(t,job(t,t.target_at),proof,new Date(+t.hard_stop_at+1)).status,'inconclusive');
  assert.equal(continuityDecision(t,job(t,start),proof,start).reason,'clock_regressed');
});
test('replacement sessions, changed adapters, synthetic evidence and partial reads cannot pass',()=>{
  const t=trial(),now=new Date(+start+1000),j=job(t,start);
  for(const patch of [{kind:'verify' as const},{expected_current:'replacement'},{session_id:'replacement'},{workflow_version:'different'}])assert.equal(continuityDecision(t,{...j,...patch},proof,now).status,'inconclusive');
  for(const summary of [{...proof,evidence:'synthetic'},{...proof,complete:false},{renewalStatus:'full'}])assert.equal(continuityDecision(t,j,summary,now).status,'inconclusive');
});
