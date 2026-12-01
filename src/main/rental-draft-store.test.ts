import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { StoredRentalIntakeDraft } from '../core/rental-intake/workflow-types';
import type { RentalIntakeMatterId } from '../core/rental-intake/types';
const encryption=vi.hoisted(()=>({isEncryptionAvailable:vi.fn(()=>true),getSelectedStorageBackend:()=> 'test',
 encryptString:(text:string)=>Buffer.from(text).map(b=>b^71),decryptString:(data:Buffer)=>Buffer.from(Buffer.from(data).map(b=>b^71)).toString('utf8')}));
vi.mock('electron',()=>({safeStorage:encryption}));
import { SecureRentalDraftStore } from './rental-draft-store';
const roots:string[]=[];
afterEach(async()=>{encryption.isEncryptionAvailable.mockReturnValue(true);for(const root of roots.splice(0)){if(dirname(resolve(root))!==resolve(tmpdir())||!root.startsWith(join(tmpdir(),'fusion-drafts-')))throw new Error('Unsafe cleanup');await rm(root,{recursive:true,force:true});}});
describe('protected rental drafts',()=>{
 it('persists under OS-account encryption, survives restart, and deletes a single matter',async()=>{
  const root=await mkdtemp(join(tmpdir(),'fusion-drafts-'));roots.push(root);const path=join(root,'drafts.json'),store=new SecureRentalDraftStore(path);
  const id='registration' as RentalIntakeMatterId,value={version:1,matterId:id,input:{data:{privateFixture:'sensitive applicant'}},savedAt:1,expiresAt:2} as unknown as StoredRentalIntakeDraft;
  await store.save(id,value);await store.flush();expect(await readFile(path,'utf8')).not.toContain('sensitive applicant');
  const reopened=new SecureRentalDraftStore(path);expect(await reopened.load(id)).toEqual(value);await reopened.clear(id);expect(await reopened.load(id)).toBeNull();
 });
 it('rejects unprotected writes and oversized drafts without overwriting the old draft',async()=>{
  const root=await mkdtemp(join(tmpdir(),'fusion-drafts-'));roots.push(root);const store=new SecureRentalDraftStore(join(root,'drafts.json')),id='registration' as RentalIntakeMatterId;
  encryption.isEncryptionAvailable.mockReturnValue(false);await expect(store.save(id,{} as StoredRentalIntakeDraft)).rejects.toThrow('安全存储不可用');
  encryption.isEncryptionAvailable.mockReturnValue(true);const valid={version:1} as StoredRentalIntakeDraft;await store.save(id,valid);
  await expect(store.save(id,{...valid,huge:'x'.repeat(2*1024*1024)} as StoredRentalIntakeDraft)).rejects.toThrow('草稿过大');expect(await store.load(id)).toEqual(valid);
 });
});
