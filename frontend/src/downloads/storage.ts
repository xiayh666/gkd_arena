// Only verified browser assets belong here. The simulation host has its own store.
export interface FileStore {
  keys(): Promise<string[]>;
  get(hash: string): Promise<Blob | undefined>;
  put(hash: string, blob: Blob): Promise<void>;
  remove(hashes: string[]): Promise<void>;
}

export class BrowserFiles implements FileStore {
  constructor(private readonly name = "arena-preview-files") {}
  private db?: Promise<IDBDatabase>;

  private open() {
    if (!this.db) {
      this.db = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(this.name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('files');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); this.db = undefined; };
          db.onclose = () => { this.db = undefined; };
          resolve(db);
        };
      }).catch(error => { this.db = undefined; throw error; });
    }
    return this.db;
  }

  private async transaction<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T> | undefined,
  ): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction('files', mode);
      const request = run(tx.objectStore('files'));
      // A successful put request can still be rolled back by quota enforcement.
      tx.oncomplete = () => resolve(request?.result as T);
      tx.onabort = () => reject(tx.error ?? new Error('本机存储操作中断'));
    });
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
