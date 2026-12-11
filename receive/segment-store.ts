export interface SavedSegment {
  digest: string;
  index: number;
  fileSize: number;
  name: string;
  type: string;
  data: Blob;
}

const STORE = "segments";
const PARTIALS = "partial-segments";

export interface PartialSegment {
  digest: string;
  index: number;
  key: string;
  totalBlocks: number;
  indices: Uint16Array;
  data: Blob;
}

export class SegmentStore {
  private connection?: Promise<IDBDatabase>;

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private open(): Promise<IDBDatabase> {
    this.connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = this.factory.open("decimen-resumable-files", 2);
      request.onupgradeneeded = (event) => {
        for (const name of event.oldVersion === 0 ? [STORE, PARTIALS] : [PARTIALS]) {
          const store = request.result.createObjectStore(name, { keyPath: ["digest", "index"] });
          store.createIndex("digest", "digest");
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onblocked = () => reject(new Error("Close other receiver tabs to upgrade the local segment database."));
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
    const counts = await Promise.all([STORE, PARTIALS].map((name) => new Promise<number>((resolve, reject) => {
      const request = db.transaction(name).objectStore(name).count();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    })));
    return counts.some((count) => count > 0);
  }

  async put(segment: SavedSegment): Promise<void> {
    await this.write((transaction) => {
      transaction.objectStore(STORE).put(segment);
      transaction.objectStore(PARTIALS).delete([segment.digest, segment.index]);
    });
  }

  async readPartials(digest: string): Promise<PartialSegment[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction(PARTIALS).objectStore(PARTIALS).index("digest").getAll(digest);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async readPartial(digest: string, index: number): Promise<PartialSegment | undefined> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const request = db.transaction(PARTIALS).objectStore(PARTIALS).get([digest, index]);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async putPartial(partial: PartialSegment): Promise<void> {
    await this.write((transaction) => {
      const key = [partial.digest, partial.index];
      const complete = transaction.objectStore(STORE).getKey(key);
      complete.onsuccess = () => {
        if (complete.result === undefined) transaction.objectStore(PARTIALS).put(partial);
      };
    });
  }

  async discardPartial(digest: string, index: number): Promise<void> {
    await this.write((transaction) => { transaction.objectStore(PARTIALS).delete([digest, index]); });
  }

  async clear(): Promise<void> {
    await this.write((transaction) => {
      transaction.objectStore(STORE).clear();
      transaction.objectStore(PARTIALS).clear();
    });
  }

  async discard(digest: string): Promise<void> {
    await this.write((transaction) => {
      for (const name of [STORE, PARTIALS]) {
        const store = transaction.objectStore(name);
        const request = store.index("digest").openKeyCursor(digest);
        request.onsuccess = () => {
          const cursor = request.result;
          if (cursor) {
            store.delete(cursor.primaryKey);
            cursor.continue();
          }
        };
      }
    });
  }

  private async write(change: (transaction: IDBTransaction) => void): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE, PARTIALS], "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      change(transaction);
    });
  }
}
