import { lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { readPrivate } from '../private-files.ts';
import { ensure, uuid } from './types.ts';
import type { Actor } from './types.ts';

// Operator-configured local reports, never browser/session capsules or API-supplied paths.
export interface ObservationSource {
  id: string; tenant: string; label: string;
  site: 'lenovo' | 'rocketcyber' | 'threatlocker' | 'bullphishid';
  progressFile: string;
}
const sites = ['lenovo','rocketcyber','threatlocker','bullphishid'];
export function validateObservations(sources: ObservationSource[] = []): void {
  ensure(Array.isArray(sources) && sources.length <= 100, 'invalid_observations');
  const checkout=resolve(import.meta.dirname,'../..'), ids=new Set<string>();
  for (const s of sources) {
    ensure(s && uuid(s.id) && !ids.has(s.id) && /^[a-zA-Z0-9_-]{1,80}$/.test(s.tenant) &&
      typeof s.label === 'string' && s.label.length > 0 && s.label.length <= 80 && sites.includes(s.site) &&
      typeof s.progressFile === 'string' && resolve(s.progressFile) === s.progressFile &&
      s.progressFile !== checkout && !s.progressFile.startsWith(checkout+'/'), 'invalid_observations');
    ids.add(s.id);
  }
}
function scoped(s: ObservationSource, actor: Actor) {
  return s.tenant === actor.tenant && (actor.runtimes === '*' || actor.runtimes.includes(s.id));
}
const object=(v: unknown): Record<string,unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string,unknown> : {};
const date=(v: unknown): string | null => typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;
const member=(v: unknown, values: string[]) => typeof v === 'string' && values.includes(v) ? v : 'unknown';
function phase(v: unknown): string {
  if (typeof v === 'string' && /^(fresh-)?activity[1-9][0-9]?$/.test(v)) return v;
  return member(v,['idle_no_browser','activity_wait','waiting_for_original_deadline_proof','later_idle_no_browser',
    'idle35','fresh-idle35','fresh-renewal','fresh-proof-after-original','fresh-later-idle','completed','stopped','authentication_required']);
}
export class Observations {
  readonly sources: ObservationSource[];
  constructor(sources: ObservationSource[] = []) { validateObservations(sources); this.sources=sources; }
  list(actor: Actor) { return this.sources.filter(s=>scoped(s,actor)).map(s=>this.read(s)); }
  detail(actor: Actor, id: string) {
    const s=this.sources.find(s=>s.id === id && scoped(s,actor)); ensure(s,'not_found',404); return this.read(s);
  }
  private read(s: ObservationSource) {
    const base={id:s.id,label:s.label,site:s.site,tier:'test',observation:true,active_jobs:0,renewal_capability:'unverified'};
    try {
      // Refuse symlink ancestors as well as the leaf; readPrivate bounds size and checks ownership/mode.
      for (let p=s.progressFile; p !== '/'; p=resolve(p,'..')) ensure(!lstatSync(p).isSymbolicLink(),'invalid_report');
      const report=object(JSON.parse(readPrivate(s.progressFile,512*1024).toString())), state=object(object(report.sites)[s.site]);
      ensure(report.schema === 1 && Object.keys(state).length > 0,'invalid_report');
      const checkpoints=[['idleDue','Idle window check'],['activityProofDue','Activity window check'],['renewalDue','Native renewal trial'],
        ['originalDeadlineProofDue','Proof after original deadline'],['laterIdleDue','Later idle check']]
        .flatMap(([key,label])=>{const at=date(state[key]); return at ? [{label,at}] : [];});
      const deadline=date(report.hardDeadline), status=member(report.status,['preparing','running','completed','stopped']);
      const events=(Array.isArray(report.events) ? report.events : []).map(object).filter(e=>e.site === s.site).slice(-100).map(e=>({
        phase:phase(e.phase),at:date(e.finishedAt),outcome:member(e.outcome,['authenticated','authentication_required','network_failure','renewal_failed','inconclusive'])
      }));
      return {...base,source_state:'available',report_status:status,phase:phase(state.phase),
        report_updated_at:lstatSync(s.progressFile).mtime.toISOString(),started_at:date(report.startedAt),finished_at:date(report.finishedAt),
        hard_deadline:deadline,report_overdue:status === 'running' && !!deadline && Date.parse(deadline)<Date.now(),
        last_authenticated_at:date(state.lastAuthenticatedSuccess),
        first_auth_failure_at:date(state.firstConfirmedAuthenticationFailure) ?? date(object(state.expiryInterval).atOrBefore),
        original_cookie_deadline:s.site === 'lenovo' ? date(object(report.originalLenovoClocks).limitingExpiryAt) : null,
        checkpoints,events};
    } catch {
      // Neither raw exceptions, provider strings, identifiers, paths nor cookie values leave this boundary.
      return {...base,source_state:'unavailable',report_status:'unknown',phase:'unknown',report_updated_at:null,
        started_at:null,finished_at:null,hard_deadline:null,report_overdue:false,last_authenticated_at:null,
        first_auth_failure_at:null,original_cookie_deadline:null,checkpoints:[],events:[]};
    }
  }
}
