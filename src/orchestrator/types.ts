export type Site = 'lenovo' | 'threatlocker' | 'rocketcyber' | 'infocyte' | 'autodesk' | 'bluebeam' | 'synthetic';
export type Kind = 'verify' | 'collect' | 'health' | 'renew' | 'action';
export type Role = 'viewer' | 'operator' | 'admin';
export interface Actor { id: string; role: Role; tenant: string; runtimes: '*' | string[]; actionWorkflows?: string[] }
export interface Runtime {
  id: string; tenant_id: string; account_ref: string; site: Site; label: string; tier: 'main' | 'test';
  desired_state: 'enabled' | 'paused' | 'disabled'; adapter_version: string | null;
  renewal_capability: 'unknown' | 'unverified' | 'validated' | 'unsupported' | 'native_refresh';
  config_blob: string | null; current_session: string | null; result_blob: string | null;
  generation: number; next_version: number; health: string; last_verified_at: Date | null;
  health_interval_seconds: number; collection_retention_limit: number; next_check_at: Date | null; next_renewal_at: Date | null;
  maintenance_enabled: boolean; maintenance_interval_seconds: number; next_session_check_at: Date | null;
}
export interface SessionRow {
  id: string; runtime_id: string; version: number; parent_id: string | null; blob_id: string; key_id: string;
  state: string; clocks: Record<string, unknown>; expires_at: Date | null; verified_at: Date | null;
}
export interface Job {
  id: string; runtime_id: string; actor: string; kind: Kind; workflow_version: string; session_id: string;
  expected_current: string | null; generation: number; owner: string; state: string; deadline_at: Date;
  lease_until: Date; cancel_requested: boolean; reason: string | null;
  purpose: 'runtime' | 'session' | 'check';
}
export class ControlError extends Error {
  status: number;
  diagnostics?: unknown;
  constructor(code: string, status = 409, diagnostics?: unknown) { super(code); this.status = status; this.diagnostics=diagnostics; }
}
export function ensure(condition: unknown, code: string, status = 409): asserts condition {
  if (!condition) throw new ControlError(code, status);
}
export const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export function authorize(actor: Actor, runtime: Pick<Runtime, 'id' | 'tenant_id'>, role: Role = 'viewer') {
  const rank = { viewer: 0, operator: 1, admin: 2 };
  ensure(actor.tenant === runtime.tenant_id && (actor.runtimes === '*' || actor.runtimes.includes(runtime.id)), 'not_found', 404);
  ensure(rank[actor.role] >= rank[role], 'forbidden', 403);
}
