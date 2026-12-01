import type { RentalIntakeDraftStore, StoredRentalIntakeDraft } from '../core/rental-intake/workflow-types';
import type { RentalIntakeMatterId } from '../core/rental-intake/types';
import { SecureSessionStore } from './session-store';
/** Reuses the OS-account encryption boundary. No document content goes to browser storage. */
export class SecureRentalDraftStore implements RentalIntakeDraftStore {
 private readonly store:SecureSessionStore;
 constructor(path:string){this.store=new SecureSessionStore(path);}
 async load(matterId:RentalIntakeMatterId):Promise<StoredRentalIntakeDraft|null>{const value=await this.store.get(matterId);if(!value)return null;
  if(Buffer.byteLength(value)>2*1024*1024)throw new Error('草稿过大，请重新导入申请表');return JSON.parse(value) as StoredRentalIntakeDraft;}
 async save(matterId:RentalIntakeMatterId,value:StoredRentalIntakeDraft){const text=JSON.stringify(value);if(Buffer.byteLength(text)>2*1024*1024)throw new Error('草稿过大，请缩小申请表后重试');await this.store.set(matterId,text);}
 clear(matterId:RentalIntakeMatterId){return this.store.delete(matterId);}
 flush(){return this.store.flush();}
}
