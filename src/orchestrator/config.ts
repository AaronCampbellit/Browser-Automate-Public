import { resolve } from 'node:path';
import { lstatSync } from 'node:fs';
import { isIP } from 'node:net';
import { readPrivate, privateDirectory } from '../private-files.ts';
import { ensure } from './types.ts';
import type { Actor } from './types.ts';
import { validateObservations } from './observations.ts';
import type { ObservationSource } from './observations.ts';
import { localMcpUrl } from '../mcp-client.ts';
import { privateOrigins } from './webhook-transport.ts';
export interface Settings {
  databaseUrl: string; blobDir: string; workDir: string; keyFile: string; keyId: string;
  port: number; origin: string; users: (Actor & { tokenHash: string })[]; allowSynthetic?: boolean;
  observations?: ObservationSource[];
  attendedCapture?: { endpoint:string };
  webhookPrivateOrigins?: string[];
  demoHttp?: { bindAddress:string };
}
// The browser origin is independent of the loopback listener behind a TLS proxy.
// Explicit canonical origins only; never derive trust from forwarded headers.
export function validateOrigin(origin: string, port: number, demoHttp?: Settings['demoHttp']): void {
  let parsed: URL;
  try { parsed=new URL(origin); } catch { ensure(false,'invalid_origin'); }
  ensure(parsed.origin === origin && !parsed.hostname.includes('*') && parsed.port !== '0', 'invalid_origin');
  if(demoHttp!==undefined){
    ensure(demoHttp!==null&&typeof demoHttp==='object'&&!Array.isArray(demoHttp)&&Object.keys(demoHttp).join(',')==='bindAddress','invalid_demo_settings');
    const address=demoHttp.bindAddress;
    ensure(typeof address==='string'&&isIP(address)===4,'private_demo_address_required');
    const [a,b]=address.split('.').map(Number);
    ensure(a===10||a===127||a===192&&b===168||a===172&&b>=16&&b<=31,'private_demo_address_required');
    ensure(origin===new URL(`http://${address}:${port}`).origin,'demo_origin_mismatch');
    return;
  }
  ensure(parsed.protocol === 'https:' || origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`, 'https_origin_required');
}
export function settings(): Settings {
  const filename = process.env.RBA_SETTINGS;
  ensure(filename, 'settings_required');
  const value = JSON.parse(readPrivate(filename, 65536).toString()) as Settings;
  ensure(typeof value.databaseUrl === 'string' && Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535, 'invalid_settings');
  validateOrigin(value.origin,value.port,value.demoHttp);
  validateObservations(value.observations);
  privateOrigins(value.webhookPrivateOrigins);
  if(value.attendedCapture){ensure(Object.keys(value.attendedCapture).join(',')==='endpoint','invalid_settings');localMcpUrl(value.attendedCapture.endpoint);}
  const checkout = resolve(import.meta.dirname, '../..');
  for (const path of [value.blobDir, value.workDir, value.keyFile]) {
    ensure(typeof path === 'string' && resolve(path) === path && path !== checkout && !path.startsWith(checkout + '/'), 'private_paths_required');
    let ancestor = path;
    while (ancestor !== '/') { ensure(!lstatSync(ancestor).isSymbolicLink(), 'private_paths_required'); ancestor = resolve(ancestor, '..'); }
  }
  privateDirectory(value.blobDir); privateDirectory(value.workDir);
  ensure(Array.isArray(value.users) && value.users.length > 0 && value.users.every(u => /^[a-zA-Z0-9_-]{1,80}$/.test(u.id) && ['viewer','operator','admin'].includes(u.role) && /^[a-f0-9]{64}$/.test(u.tokenHash) && typeof u.tenant === 'string' && (u.runtimes === '*' || Array.isArray(u.runtimes))), 'invalid_users');
  return value;
}
