/**
 * Storage abstraction.
 *
 * `KeyValueStore` is implemented by IndexedDB (the real extension) and by an
 * in-memory store (unit tests and private-mode fallback). Repositories only depend
 * on the interface, so memory logic can be tested without a browser.
 */

export type StoreName =
  | "facts"
  | "fact_versions"
  | "projects"
  | "requirements"
  | "goals"
  | "audit_results"
  | "sources"
  | "settings"
  | "events"
  | "dismissals"
  | "handoffs"
  | "responses";

export const STORES: StoreName[] = [
  "facts",
  "fact_versions",
  "projects",
  "requirements",
  "goals",
  "audit_results",
  "sources",
  "settings",
  "events",
  "dismissals",
  "handoffs",
  "responses",
];

export const STORE_INDEXES: Partial<Record<StoreName, Array<{ name: string; keyPath: string }>>> = {
  fact_versions: [{ name: "factId", keyPath: "factId" }],
  audit_results: [{ name: "createdAt", keyPath: "createdAt" }],
  events: [{ name: "at", keyPath: "at" }],
  responses: [{ name: "site", keyPath: "site" }],
  sources: [{ name: "domain", keyPath: "domain" }],
};

export interface KeyValueStore {
  init(): Promise<void>;
  getAll<T>(store: StoreName): Promise<T[]>;
  get<T>(store: StoreName, key: string): Promise<T | undefined>;
  put<T extends { id?: string }>(store: StoreName, value: T): Promise<void>;
  putMany<T extends { id?: string }>(store: StoreName, values: T[]): Promise<void>;
  remove(store: StoreName, key: string): Promise<void>;
  clear(store: StoreName): Promise<void>;
  count(store: StoreName): Promise<number>;
  /** Bulk delete by predicate (implemented client-side for portability). */
  removeWhere(store: StoreName, predicate: (value: unknown) => boolean): Promise<number>;
  /** Whether this store persists across sessions. */
  readonly persistent: boolean;
}

/** In-memory implementation, also used as a fallback if IndexedDB is unavailable. */
export class MemoryStore implements KeyValueStore {
  readonly persistent = false;
  private data = new Map<StoreName, Map<string, { id?: string }>>();

  async init(): Promise<void> {
    for (const store of STORES) if (!this.data.has(store)) this.data.set(store, new Map());
  }

  private table(store: StoreName): Map<string, { id?: string }> {
    let table = this.data.get(store);
    if (!table) {
      table = new Map();
      this.data.set(store, table);
    }
    return table;
  }

  async getAll<T>(store: StoreName): Promise<T[]> {
    return Array.from(this.table(store).values()) as T[];
  }

  async get<T>(store: StoreName, key: string): Promise<T | undefined> {
    return this.table(store).get(key) as T | undefined;
  }

  async put<T extends { id?: string }>(store: StoreName, value: T): Promise<void> {
    const key = value.id ?? `anon_${this.table(store).size}_${Date.now()}`;
    this.table(store).set(key, { ...value, id: key });
  }

  async putMany<T extends { id?: string }>(store: StoreName, values: T[]): Promise<void> {
    for (const value of values) await this.put(store, value);
  }

  async remove(store: StoreName, key: string): Promise<void> {
    this.table(store).delete(key);
  }

  async clear(store: StoreName): Promise<void> {
    this.table(store).clear();
  }

  async count(store: StoreName): Promise<number> {
    return this.table(store).size;
  }

  async removeWhere(store: StoreName, predicate: (value: unknown) => boolean): Promise<number> {
    let removed = 0;
    for (const [key, value] of Array.from(this.table(store).entries())) {
      if (predicate(value)) {
        this.table(store).delete(key);
        removed++;
      }
    }
    return removed;
  }
}

/** Real IndexedDB implementation. */
export class IndexedDbStore implements KeyValueStore {
  readonly persistent = true;
  private db: IDBDatabase | null = null;
  private opening: Promise<void> | null = null;

  constructor(private readonly databaseName = "ai_guard", private readonly version = 1) {}

  init(): Promise<void> {
    if (this.db) return Promise.resolve();
    if (this.opening) return this.opening;
    this.opening = new Promise<void>((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is not available in this context"));
        return;
      }
      const request = indexedDB.open(this.databaseName, this.version);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const store of STORES) {
          if (!db.objectStoreNames.contains(store)) {
            const created = db.createObjectStore(store, { keyPath: "id" });
            for (const index of STORE_INDEXES[store] ?? []) {
              created.createIndex(index.name, index.keyPath, { unique: false });
            }
          }
        }
      };
      request.onsuccess = () => {
        this.db = request.result;
        this.db.onversionchange = () => {
          this.db?.close();
          this.db = null;
        };
        resolve();
      };
      request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
      request.onblocked = () => reject(new Error("IndexedDB upgrade blocked by another tab"));
    });
    return this.opening;
  }

  private async tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (objectStore: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    await this.init();
    const db = this.db;
    if (!db) throw new Error("IndexedDB is not open");
    return new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const objectStore = transaction.objectStore(store);
      const request = fn(objectStore);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error(`IndexedDB request failed for ${store}`));
      transaction.onabort = () => reject(transaction.error ?? new Error("Transaction aborted"));
    });
  }

  async getAll<T>(store: StoreName): Promise<T[]> {
    const result = await this.tx<T[]>(store, "readonly", (os) => os.getAll() as IDBRequest<T[]>);
    return result ?? [];
  }

  async get<T>(store: StoreName, key: string): Promise<T | undefined> {
    return (await this.tx<T | undefined>(store, "readonly", (os) => os.get(key) as IDBRequest<T | undefined>)) ?? undefined;
  }

  async put<T extends { id?: string }>(store: StoreName, value: T): Promise<void> {
    const key = value.id ?? `anon_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await this.tx(store, "readwrite", (os) => os.put({ ...value, id: key }) as IDBRequest<IDBValidKey>);
  }

  async putMany<T extends { id?: string }>(store: StoreName, values: T[]): Promise<void> {
    for (const value of values) await this.put(store, value);
  }

  async remove(store: StoreName, key: string): Promise<void> {
    await this.tx(store, "readwrite", (os) => os.delete(key) as IDBRequest<undefined>);
  }

  async clear(store: StoreName): Promise<void> {
    await this.tx(store, "readwrite", (os) => os.clear() as IDBRequest<undefined>);
  }

  async count(store: StoreName): Promise<number> {
    return (await this.tx<number>(store, "readonly", (os) => os.count())) ?? 0;
  }

  async removeWhere(store: StoreName, predicate: (value: unknown) => boolean): Promise<number> {
    const all = await this.getAll<{ id: string }>(store);
    let removed = 0;
    for (const item of all) {
      if (predicate(item)) {
        await this.remove(store, item.id);
        removed++;
      }
    }
    return removed;
  }
}

/** Choose a store implementation for the current environment. */
export function createStore(name = "ai_guard"): KeyValueStore {
  if (typeof indexedDB === "undefined") return new MemoryStore();
  return new IndexedDbStore(name);
}
