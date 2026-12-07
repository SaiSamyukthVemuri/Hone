import "server-only";

export const DEFAULT_EXPIRY_SKEW_MS = 60_000;

type Entry = { accessToken: string; expiresAtMs: number };

export type AccessTokenCache = {
  get(connectionId: string, nowMs: number, skewMs?: number): string | null;
  set(connectionId: string, accessToken: string, expiresAtMs: number): void;
  clear(connectionId: string): void;
  clearAll(): void;
  size(): number;
};

export function createAccessTokenCache(): AccessTokenCache {
  const store = new Map<string, Entry>();
  return {
    get(connectionId, nowMs, skewMs = DEFAULT_EXPIRY_SKEW_MS) {
      const e = store.get(connectionId);
      if (!e) return null;
      if (nowMs >= e.expiresAtMs - skewMs) {
        store.delete(connectionId);
        return null;
      }
      return e.accessToken;
    },
    set(connectionId, accessToken, expiresAtMs) {
      store.set(connectionId, { accessToken, expiresAtMs });
    },
    clear(connectionId) {
      store.delete(connectionId);
    },
    clearAll() {
      store.clear();
    },
    size() {
      return store.size;
    },
  };
}

export const processAccessTokenCache: AccessTokenCache = createAccessTokenCache();
