import type { ScrapeyyScope } from '../scrapeyy-scope.ts';
import { AD_AUTH_ORIGINS } from './autodesk-contract.ts';
import { BB_ORIGINS } from './bluebeam-contract.ts';
import { edrConfig } from './infocyte-contract.ts';
import { K1_UI, K1_API } from './kaseyaone-contract.ts';
import { RC_ORIGIN } from './rocketcyber-contract.ts';
import { TL_ORIGIN } from './threatlocker-contract.ts';

const hosts = (origins: readonly string[]) => origins.map(origin => new URL(origin).hostname);
const fixed = (origins: readonly string[], domainCookieHosts: readonly string[], storageOrigins = origins): ScrapeyyScope =>
  ({ origins, storageOrigins, cookieHosts: hosts(origins), domainCookieHosts });

export const lenovoImportScope = fixed(['https://account.lenovo.com', 'https://openapi.lenovo.com', 'https://www.lenovo.com',
  'https://passport.lenovo.com', 'https://bpsso.lenovo.com'], ['lenovo.com']);
export const autodeskImportScope = fixed(AD_AUTH_ORIGINS, ['autodesk.com', 'auth.autodesk.com']);
export const bluebeamImportScope = fixed(BB_ORIGINS, ['bluebeam.com']);
export const threatlockerImportScope = fixed([TL_ORIGIN], ['threatlocker.com']);
export const rocketcyberImportScope = fixed([RC_ORIGIN], ['rocketcyber.com']);
export const kaseyaoneImportScope = fixed([K1_UI, K1_API], []);
export const infocyteImportScope = (config: unknown): ScrapeyyScope => fixed([edrConfig(config).origin], []);
