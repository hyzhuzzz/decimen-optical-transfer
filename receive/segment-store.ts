export interface SavedSegment {
  digest: string;
  index: number;
  fileSize: number;
  name: string;
  type: string;
  data: Blob;
}

const STORE = "segments";

export class SegmentStore {
  private connection?: Promise<IDBDatabase>;

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private open(): Promise<IDBDatabase> {
    this.connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open("decimen-resumable-files", 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE, { keyPath: ["digest", "index"] });
        store.createIndex("digest", "digest");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return this.connection;
  }

  async read(digest: string): Promise<SavedSegment[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE).objectStore(STORE).index("digest").getAll(digest);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async hasSaved(): Promise<boolean> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction(STORE).objectStore(STORE).count();
      request.onsuccess = () => resolve(request.result > 0);
      request.onerror = () => reject(request.error);
    });
  }

  async put(segment: SavedSegment): Promise<void> {
    await this.write((store) => { store.put(segment); });
  }

  async clear(): Promise<void> {
    await this.write((store) => { store.clear(); });
  }

  async discard(digest: string): Promise<void> {
    await this.write((store) => {
      const request = store.index("digest").openKeyCursor(digest);
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        }
      };
    });
  }

  private async write(change: (store: IDBObjectStore) => void): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      change(transaction.objectStore(STORE));
    });
  }
}
