import { createHash } from 'node:crypto';
import { array, object } from '../model.ts';
import { requireThat } from '../errors.ts';
import { bbCreateUser } from './bluebeam-action-contract.ts';
import type { BBCreateUser } from './bluebeam-action-contract.ts';
import { AD_API, AD_ORIGIN, adAllowed, adPoolsPath } from './autodesk-contract.ts';
import type { ADConfig, ADInventory } from './autodesk-contract.ts';

export const AD_ACTION = 'autodesk.create_user@1';
export const AD_ACTION_CONTEXT = 'browser-automate:autodesk:action:v1';
export const AD_ACTION_RESPONSE = 'browser-automate:autodesk:action-response:v1';
export const adCreateUser = bbCreateUser;
export type ADCreateUser = BBCreateUser;
const DEFAULT_BLOCKER = 'Team default product assignments would grant access to the new user.';
const PROOF_BLOCKER = 'Fresh verification of team defaults is required before creating a user.';
const safeId = (v: unknown): string => {
 requireThat(typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,255}$/.test(v), 'source_schema_invalid'); return v;
};
const count = (v: unknown, maximum = 10000): number => {
 requireThat(Number.isSafeInteger(v) && Number(v) >= 0 && Number(v) <= maximum, 'incomplete_scope'); return Number(v);
};
const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ?
 Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, value]) => [k, canonical(value)])) : v;
const hash = (v: unknown): string => createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
export interface ADActionSafety {
 schema: 1; teamId: string; email: string; checkedAt: string;
 classificationMode: 'user_management_based' | 'domain_based'; guest: boolean;
 everyoneGroupId: string; defaultAssignmentCount: number; hideMarketingOptIn: boolean;
 fingerprint: string; blockers: string[];
}
/** A producer-only receipt: raw policy evidence is hashed before it is discarded; its encrypted envelope supplies integrity. */
export function adSafety(value: unknown, c: ADConfig, input: ADCreateUser, fresh = true): ADActionSafety {
 const p = object(value), keys = ['schema','teamId','email','checkedAt','classificationMode','guest','everyoneGroupId','defaultAssignmentCount','hideMarketingOptIn','fingerprint','blockers'];
 requireThat(Object.keys(p).length === keys.length && Object.keys(p).every(k => keys.includes(k)) && p.schema === 1, 'source_schema_invalid');
 requireThat(p.teamId === c.teamId && p.email === input.email, 'account_mismatch');
 requireThat(typeof p.checkedAt === 'string' && Number.isFinite(Date.parse(p.checkedAt)) && Date.parse(p.checkedAt) <= Date.now() + 30000 &&
  (!fresh || Date.now() - Date.parse(p.checkedAt) <= 300000), 'incomplete_scope');
 requireThat(['user_management_based','domain_based'].includes(String(p.classificationMode)) && typeof p.guest === 'boolean' &&
  (p.classificationMode !== 'user_management_based' || p.guest === false) && typeof p.hideMarketingOptIn === 'boolean' &&
  typeof p.fingerprint === 'string' && /^[a-f0-9]{64}$/.test(p.fingerprint), 'source_schema_invalid');
 const defaultAssignmentCount = count(p.defaultAssignmentCount), blockers = array(p.blockers, 1);
 requireThat(JSON.stringify(blockers) === JSON.stringify(defaultAssignmentCount ? [DEFAULT_BLOCKER] : []), 'source_schema_invalid');
 return { schema:1, teamId:c.teamId, email:input.email, checkedAt:p.checkedAt, classificationMode:p.classificationMode as ADActionSafety['classificationMode'],
  guest:p.guest, everyoneGroupId:safeId(p.everyoneGroupId), defaultAssignmentCount, hideMarketingOptIn:p.hideMarketingOptIn,
  fingerprint:p.fingerprint, blockers:blockers as string[] };
}
export const adMatching = (s: ADInventory, p: ADCreateUser) => s.users.filter(u => u.email.toLowerCase() === p.email);
export function adCreated(s: ADInventory, p: ADCreateUser) {
 const users = adMatching(s,p); requireThat(users.length === 1 && users[0].role === 'user' && users[0].assignments.length === 0, 'incomplete_scope'); return users[0];
}
export function adActionPreview(s: ADInventory, input: ADCreateUser, safety?: unknown) {
 requireThat(['primaryadmin','secondaryadmin'].includes(s.adminRole), 'permission_denied');
 const existing = adMatching(s,input), proof = safety ? adSafety(safety,{schema:1,teamId:s.teamId,teamName:s.teamName,maxPages:100},input) : null;
 const blockers = existing.length ? [] : proof ? proof.blockers : [PROOF_BLOCKER];
 return { workflow:AD_ACTION, organizationId:s.teamId, organizationName:s.teamName, teamId:s.teamId, teamName:s.teamName, input,
  operation:existing.length ? 'already_exists' : 'create', existing, verifiedAt:s.finishedAt, confirmationRequired:true,
  canExecute:blockers.length === 0, blockers, safety:proof,
  classification:proof ? proof.guest ? 'External user (regular, non-admin)' : 'Standard user (regular, non-admin)' : existing.length ? 'Existing user remains unchanged' : 'Not yet verified',
  invitation:'Autodesk may send an invitation to create an Autodesk account. Existing Autodesk accounts may be verified immediately and retain their existing profile name. No products or groups are assigned by this action.' };
}
export const adCreateUrl = (c: ADConfig) => `${AD_API}/api/v1/apigee/teams/${c.teamId}/users`;
export function adCreateRequest(c: ADConfig, input: ADCreateUser, adminId: string, safety: ADActionSafety) {
 const proof = adSafety(safety,c,input); requireThat(proof.blockers.length === 0, 'permission_denied');
 return { firstName:input.firstName, lastName:input.lastName, emailId:input.email, returnUrl:AD_ORIGIN, invitedBy:safeId(adminId), hideMarketingOptIn:proof.hideMarketingOptIn };
}
export const adSafetyTeamUrl = (c: ADConfig) => `${AD_API}/api/v1/apigee/teams/${c.teamId}`;
export const adEveryoneUrl = (c: ADConfig) => `${AD_API}/api/v1/apigee/teams/${c.teamId}/groups?offset=0&limit=1&filter[groupType]=everyone&includeAssignments=true`;
export const adDefaultAssignmentsUrl = (groupId: string) => `${AD_API}/api/v2/assignintent?filter[subjectIds]=${encodeURIComponent(safeId(groupId))}`;
export function adDomainsUrl(c: ADConfig, page: number) {
 requireThat(Number.isSafeInteger(page) && page >= 0 && page < c.maxPages, 'incomplete_scope');
 return `${AD_API}/api/v1/apigee/teams/${c.teamId}/user-role-policy/internal-user/domains?includeUserCount=true&limit=100&offset=${page*100}`;
}
/** Safety reads are separate from the inventory policy and never authorize a write. */
export function adSafetyAllowed(raw: string, c: ADConfig, groupId?: string) {
 try {
  const u = new URL(raw); if (u.origin !== AD_API || u.username || u.password || u.hash) return false;
  if ([adSafetyTeamUrl(c),adEveryoneUrl(c),AD_API+adPoolsPath(c)].includes(raw)) return true;
  if (groupId && raw === adDefaultAssignmentsUrl(groupId)) return true;
  const page = Number(u.searchParams.get('offset'))/100;
  return raw === adDomainsUrl(c,page);
 } catch { return false; }
}
export function adActionAllowed(url: string, method: string, body: string | null, c: ADConfig, userId: string, input: ADCreateUser, safety: ADActionSafety | null | undefined, armed: boolean) {
 try {
  if (method === 'GET' && (adAllowed(url,method,c,userId) || adSafetyAllowed(url,c,safety?.everyoneGroupId))) return true;
  return !!safety && armed && method === 'POST' && url === adCreateUrl(c) && body === JSON.stringify(adCreateRequest(c,input,userId,safety));
 } catch { return false; }
}
function page(input: unknown, limit: number, offset: number, length: number, maximum: number) {
 const p = object(input), total = count(p.totalResults, maximum);
 requireThat(p.limit === limit && p.offset === offset && offset <= total && length === Math.min(limit,total-offset) &&
  (offset+length < total ? typeof p.nextUrl === 'string' && p.nextUrl.length > 0 : p.nextUrl == null || p.nextUrl === ''), 'incomplete_scope'); return total;
}
function team(input: unknown, c: ADConfig) {
 const root = object(input), hasTeam = Object.hasOwn(root,'team'), hasTenant = Object.hasOwn(root,'tenant');
 // Both envelopes occur in the published client. Never merge competing scope facts.
 requireThat(hasTeam !== hasTenant, 'source_schema_invalid');
 const t = object(hasTeam ? root.team : root.tenant), id = hasTeam ? t.id ?? t.Id : t.oxygenId;
 requireThat((typeof id === 'string' || Number.isSafeInteger(id)) && String(id) === c.teamId, 'account_mismatch');
 for (const key of ['id','Id','oxygenId']) if (t[key] !== undefined) requireThat(String(t[key]) === c.teamId, 'account_mismatch');
 if (t.alias !== undefined) requireThat(t.alias === c.teamName, 'account_mismatch');
 requireThat(t.externalUserClassification === 'user_management_based' || t.externalUserClassification === 'domain_based', 'source_schema_invalid');
 return t.externalUserClassification;
}
/** Only the scoped native policy reads can establish absence of automatic product grants. */
export async function adReadActionSafety(c: ADConfig, input: ADCreateUser, read: (url: string) => Promise<unknown>, signal: AbortSignal, bindGroup?: (id: string) => void): Promise<ADActionSafety> {
 const get = async (url: string) => { requireThat(!signal.aborted,'collection_cancelled'); const v = await read(url); requireThat(!signal.aborted,'collection_cancelled'); return v; };
 const classificationMode = team(await get(adSafetyTeamUrl(c)),c);
 const groupResponse = object(await get(adEveryoneUrl(c))), groups = array(groupResponse.groups,1);
 requireThat(page(groupResponse.pagination,1,0,groups.length,1) === 1 && groups.length === 1, 'incomplete_scope');
 const group = object(groups[0]), everyoneGroupId = safeId(group.oxygenId);
 requireThat(group.groupType === 'everyone', 'incomplete_scope');
 for (const k of ['teamId','tenantId']) if (group[k] !== undefined) requireThat(String(group[k]) === c.teamId, 'account_mismatch');
 const groupAssignments = group.assignments === undefined ? [] : array(group.assignments,10000);
 bindGroup?.(everyoneGroupId);
 const assignmentResponse = object(await get(adDefaultAssignmentsUrl(everyoneGroupId))), assignments = array(assignmentResponse.data,10000);
 if (assignmentResponse.pagination !== undefined) requireThat(page(assignmentResponse.pagination,assignments.length || 1,0,assignments.length,10000) === assignments.length, 'incomplete_scope');
 // Never filter grants by a guessed disabled/status/feature field. Any entry prevents an unlicensed invitation.
 const defaultAssignmentCount = Math.max(assignments.length,groupAssignments.length);
 const pools = object(await get(AD_API+adPoolsPath(c))), usage = array(pools.results,1000).map(v => {
  const p = object(v), pool = object(p.pool); requireThat(typeof pool.key === 'string' && pool.key.length > 0 && pool.key.length <= 500 && typeof pool.type === 'string' && pool.type.length > 0 && pool.type.length <= 100, 'source_schema_invalid');
  requireThat(p.intendedUsage == null || typeof p.intendedUsage === 'string' && p.intendedUsage.length <= 100, 'source_schema_invalid');
  return { key:pool.key, type:pool.type, intendedUsage:typeof p.intendedUsage === 'string' ? p.intendedUsage.toLowerCase() : null };
 }).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
 const hideMarketingOptIn = usage.some(p => ['education','student','educational institution'].includes(p.intendedUsage ?? ''));
 const domains: string[] = [];
 if (classificationMode === 'domain_based') {
  let total: number | undefined;
  for (let i = 0; i < c.maxPages; i++) {
   const response = object(await get(adDomainsUrl(c,i))), rows = array(response.results,100);
   const n = page(response.pagination,100,i*100,rows.length,c.maxPages*100); requireThat(total === undefined || n === total,'incomplete_scope'); total = n;
   for (const value of rows) {
    const d = object(value); requireThat(typeof d.name === 'string' && d.name.length <= 253 && /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,63}$/.test(d.name) &&
     !d.name.includes('..') && d.name.split('.').every(s => s.length <= 63), 'source_schema_invalid');
    const name = d.name.toLowerCase(); requireThat(!domains.includes(name),'incomplete_scope'); domains.push(name);
   }
   if (domains.length === total) break;
  }
  requireThat(total !== undefined && domains.length === total && total > 0,'incomplete_scope'); domains.sort();
 }
 requireThat(team(await get(adSafetyTeamUrl(c)),c) === classificationMode,'incomplete_scope');
 const guest = classificationMode === 'domain_based' && !domains.includes(input.email.split('@')[1]);
 const fingerprint = hash({ teamId:c.teamId,email:input.email,classificationMode,guest,everyoneGroupId,assignments:assignments.map(canonical).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),
  groupAssignments:groupAssignments.map(canonical).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))),domains,usage,hideMarketingOptIn });
 return adSafety({schema:1,teamId:c.teamId,email:input.email,checkedAt:new Date().toISOString(),classificationMode,guest,everyoneGroupId,defaultAssignmentCount,
  hideMarketingOptIn,fingerprint,blockers:defaultAssignmentCount ? [DEFAULT_BLOCKER] : []},c,input);
}
