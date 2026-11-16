import { CACHE_CAP } from '../shared/config';
import type { Verdict } from '../shared/types';

// Offscreen documents can't use chrome.storage, so local persistence is IndexedDB.

const db = new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open('feedbouncer', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const store = (await db).transaction('kv').objectStore('kv');
  return new Promise((resolve, reject) => {
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const tx = (await db).transaction('kv', 'readwrite');
  tx.objectStore('kv').put(value, key);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/** Verdict cache: `postId|ruleVersions` → Verdict. Map insertion order doubles as LRU order. */
const verdicts = new Map<string, Verdict>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;

export const cacheKey = (postId: string, ruleVersions: string) => `${postId}|${ruleVersions}`;

export async function loadCache(): Promise<void> {
  const saved = await kvGet<[string, Verdict][]>('verdicts').catch(() => undefined);
  for (const [k, v] of saved ?? []) verdicts.set(k, v);
}

export function cacheGet(key: string): Verdict | undefined {
  const v = verdicts.get(key);
  if (v) {
    verdicts.delete(key); // refresh recency
    verdicts.set(key, v);
  }
  return v;
}

export function cacheSet(key: string, verdict: Verdict): void {
  verdicts.delete(key);
  verdicts.set(key, verdict);
  while (verdicts.size > CACHE_CAP) verdicts.delete(verdicts.keys().next().value as string);
  saveTimer ??= setTimeout(() => {
    saveTimer = undefined;
    void kvSet('verdicts', [...verdicts]).catch(() => {});
  }, 3000);
}
