// IndexedDB: a small database inside the browser. Unlike localStorage it's asynchronous (big
// writes don't freeze the page) and has transactions. It holds two things per user and event:
//   - the last state the server confirmed, so the page can open without a network
//   - the queue of edits that still have to be sent
import type { EventDetail, EventState, Op, SyncStorage } from "@relay/shared";

const DB_NAME = "relay";
let opening: Promise<IDBDatabase> | undefined;

function openDb(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("states");
      request.result.createObjectStore("details");
      request.result
        .createObjectStore("pending", { keyPath: "opId" })
        .createIndex("scope", "scope");
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab wants to delete or upgrade the database: let go instead of blocking it.
      db.onversionchange = () => {
        db.close();
        opening = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
  opening.catch(() => (opening = undefined));
  return opening;
}

/** Runs one request in its own transaction, and resolves when it's really on disk. */
async function run<T>(
  store: string,
  mode: IDBTransactionMode,
  action: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// The user id is part of every key: on a shared lab computer, one person's queued edits must
// never be sent in someone else's name.
const scopeOf = (userId: string, eventId: string) => `${userId}:${eventId}`;
const warn = (err: unknown) => console.warn("Offline storage unavailable:", err);

interface SavedState {
  state: EventState;
  clockOffset: number;
}

/** If the browser blocks IndexedDB (some private modes), editing still works, just not offline. */
export function eventStorage(userId: string, eventId: string): SyncStorage {
  const scope = scopeOf(userId, eventId);
  return {
    async load() {
      try {
        const [saved, pending] = await Promise.all([
          run<SavedState | undefined>("states", "readonly", (s) => s.get(scope)),
          run<{ op: Op }[]>("pending", "readonly", (s) => s.index("scope").getAll(scope)),
        ]);
        return {
          state: saved?.state ?? null,
          clockOffset: saved?.clockOffset ?? 0,
          pending: pending.map((p) => p.op),
        };
      } catch (err) {
        warn(err);
        return { state: null, clockOffset: 0, pending: [] };
      }
    },
    saveState: (state, clockOffset) =>
      run("states", "readwrite", (s) => s.put({ state, clockOffset }, scope)).then(() => {}, warn),
    addPending: (op) =>
      run("pending", "readwrite", (s) => s.put({ opId: op.opId, scope, op })).then(() => {}, warn),
    removePending: (opId) =>
      run("pending", "readwrite", (s) => s.delete(opId)).then(() => {}, warn),
  };
}

export const saveDetail = (userId: string, detail: EventDetail) =>
  run("details", "readwrite", (s) => s.put(detail, scopeOf(userId, detail.event.id))).then(
    () => {},
    warn,
  );
export const loadDetail = (userId: string, eventId: string) =>
  run<EventDetail | undefined>("details", "readonly", (s) => s.get(scopeOf(userId, eventId))).catch(
    () => undefined,
  );

export const unsentEdits = () =>
  run<number>("pending", "readonly", (s) => s.count()).catch(() => 0);

/** On sign-out: leave nothing about the club behind on this computer. */
export async function clearOfflineData(): Promise<void> {
  const db = await opening?.catch(() => undefined);
  db?.close();
  opening = undefined;
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
}
