import * as Effect from 'effect/Effect';
import {fromPromise, run} from '../core/tasks';
import {transaction} from '../core/indexeddb';

// Only verified browser assets belong here. The simulation host has its own store.
export interface FileStore {
  keys(): Promise<string[]>;
  get(hash: string): Promise<Blob | undefined>;
  put(hash: string, blob: Blob): Promise<void>;
  remove(hashes: string[]): Promise<void>;
  close?(): void;
}

export class BrowserFiles implements FileStore {
  constructor(private readonly name = "arena-preview-files") {}
  private db?: Promise<IDBDatabase>;

  close() {
    const db = this.db;
    this.db = undefined;
    if (db) void db.then(value => value.close(), () => {});
  }

  private open() {
    if (!this.db) {
      this.db = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(this.name, 1);
        let blocked = false;
        request.onblocked = () => {
          blocked = true;
          reject(Error('请关闭其他 Arena 窗口后重试'));
        };
        request.onupgradeneeded = () => request.result.createObjectStore('files');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          if (blocked) { db.close(); return; }
          db.onversionchange = () => { db.close(); this.db = undefined; };
          db.onclose = () => { this.db = undefined; };
          resolve(db);
        };
      }).catch(error => { this.db = undefined; throw error; });
    }
    return this.db;
  }

  private transaction<T>(
    mode: IDBTransactionMode,
    action: (store: IDBObjectStore) => IDBRequest<T> | undefined,
  ) {
    return run(Effect.flatMap(fromPromise(() => this.open()), db =>
      transaction(db, 'files', mode, action, error => error ?? Error('本机存储操作中断')),
    ));
  }

  async keys() {
    return (await this.transaction('readonly', s => s.getAllKeys())).map(String);
  }

  get(hash: string) {
    return this.transaction<Blob | undefined>('readonly', s => s.get(hash));
  }

  async put(hash: string, blob: Blob) {
    await this.transaction('readwrite', s => s.put(blob, hash));
  }

  remove(hashes: string[]) {
    return this.transaction<void>('readwrite', store => {
      for (const hash of hashes) store.delete(hash);
      return undefined;
    });
  }
}
