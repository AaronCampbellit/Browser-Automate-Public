import { join, resolve } from 'node:path';
import { lstatSync, unlinkSync } from 'node:fs';
import { EncryptedFiles } from '../crypto.ts';
import { privateDirectory } from '../private-files.ts';
import { ensure, uuid } from '../orchestrator/types.ts';
import type { Runtime } from '../orchestrator/types.ts';
export class Blobs {
  root: string; keyId: string; crypto: EncryptedFiles;
  constructor(root: string, keyFile: string, keyId: string) {
    this.root = resolve(root); this.keyId = keyId;
    ensure(/^[a-zA-Z0-9_-]{1,80}$/.test(keyId), 'invalid_key_id');
    privateDirectory(this.root); this.crypto = new EncryptedFiles(keyFile);
  }
  context(runtime: Pick<Runtime, 'id' | 'tenant_id'>, id: string, kind: 'session' | 'config' | 'result') {
    ensure(uuid(runtime.id) && uuid(id), 'invalid_reference');
    return JSON.stringify(['browser-automate', 1, this.keyId, runtime.tenant_id, runtime.id, kind, id]);
  }
  put(runtime: Pick<Runtime, 'id' | 'tenant_id'>, id: string, kind: 'session' | 'config' | 'result', value: unknown) {
    this.crypto.write(join(this.root, `${id}.enc`), value, this.context(runtime, id, kind), true);
  }
  get(runtime: Pick<Runtime, 'id' | 'tenant_id'>, id: string, kind: 'session' | 'config' | 'result'): unknown {
    const context = this.context(runtime, id, kind);
    return this.crypto.read(join(this.root, `${id}.enc`), context);
  }
  removeResult(runtime: Pick<Runtime, 'id' | 'tenant_id'>, id: string) {
    this.context(runtime,id,'result'); privateDirectory(this.root);
    try {
      const path=join(this.root,`${id}.enc`),s=lstatSync(path);
      ensure(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&(s.mode&0o077)===0&&s.uid===process.getuid?.(),'storage_error');
      unlinkSync(path);
    } catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT')throw new Error('storage_error'); }
  }
}
