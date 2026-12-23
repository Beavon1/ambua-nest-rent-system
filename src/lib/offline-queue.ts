"use client";

/**
 * Work saved on the phone while there is no signal (IndexedDB).
 *
 * `scope` separates people and links that share a phone: an entry is only ever
 * sent under the login that made it. Entries keep a path relative to the API
 * base, so a portal token is never written to storage.
 */
const DB_NAME = "ambua-field";

export interface QueueItem {
  id: string;
  scope: string;
  path: string;
  body: Record<string, unknown>;
  label: string;
  /** A newer entry with the same key replaces the old one. */
  replaceKey: string;
  createdAt: number;
  /** Why the server refused it; the person has to correct or discard it. */
  error: string;
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("queue", { keyPath: "id" }).createIndex("scope", "scope");
      request.result.createObjectStore("cache");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(
  store: "queue" | "cache",
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const database = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = database.transaction(store, mode);
      const request = action(tx.objectStore(store));
      // A write counts only once the transaction is on disk.
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    database.close();
  }
}

export const readCache = <T>(key: string) =>
  run<T | undefined>("cache", "readonly", (store) => store.get(key));
export const writeCache = (key: string, value: unknown) =>
  run("cache", "readwrite", (store) => store.put(value, key));
export const removeQueued = (id: string) =>
  run("queue", "readwrite", (store) => store.delete(id));

export async function listQueued(scope: string): Promise<QueueItem[]> {
  const rows = await run<QueueItem[]>("queue", "readonly", (store) =>
    store.index("scope").getAll(scope)
  );
  return rows.sort((a, b) => a.createdAt - b.createdAt);
}

export async function enqueue(
  item: Pick<QueueItem, "scope" | "path" | "body" | "label" | "replaceKey">
): Promise<void> {
  if (item.replaceKey) {
    for (const old of await listQueued(item.scope)) {
      if (old.replaceKey === item.replaceKey) await removeQueued(old.id);
    }
  }
  await run("queue", "readwrite", (store) =>
    store.put({ ...item, id: crypto.randomUUID(), createdAt: Date.now(), error: "" })
  );
}

export type SendResult = { state: "sent" } | { state: "offline" } | { state: "refused"; error: string };

export async function sendNow(
  base: string,
  path: string,
  body: Record<string, unknown>
): Promise<SendResult> {
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { state: "offline" };
  }
  if (response.ok) return { state: "sent" };
  // Server trouble, rate limits and an expired login all clear up later, so the
  // entry stays queued instead of being marked as wrong.
  if (response.status >= 500 || response.status === 429 || response.status === 401) {
    return { state: "offline" };
  }
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  return { state: "refused", error: data.error || "The office system refused this entry." };
}

async function flushScope(base: string, scope: string): Promise<number> {
  let sent = 0;
  for (const item of await listQueued(scope)) {
    if (item.error) continue;
    const result = await sendNow(base, item.path, item.body);
    if (result.state === "offline") break;
    if (result.state === "sent") {
      await removeQueued(item.id);
      sent += 1;
    } else {
      await run("queue", "readwrite", (store) => store.put({ ...item, error: result.error }));
    }
  }
  return sent;
}

let flushing: Promise<number> | null = null;
/** Sends everything waiting, oldest first. Returns how many were accepted. */
export function flushQueue(base: string, scope: string): Promise<number> {
  flushing ??= flushScope(base, scope).finally(() => {
    flushing = null;
  });
  return flushing;
}

/** On sign-out: forget unit lists. Unsent work stays for its owner. */
export async function clearFieldCache(): Promise<void> {
  try {
    localStorage.removeItem(CONSOLE_SCOPE_KEY);
    await run("cache", "readwrite", (store) => store.clear());
  } catch {
    // Private browsing without storage has nothing to clear.
  }
}

export const CONSOLE_SCOPE_KEY = "ambua-field-scope";

export async function linkScope(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return `link:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}
