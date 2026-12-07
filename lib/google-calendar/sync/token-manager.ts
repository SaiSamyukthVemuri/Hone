import "server-only";
import { type AccessTokenCache, DEFAULT_EXPIRY_SKEW_MS } from "./access-token-cache";
import type { GoogleRestClient } from "./google-rest-client";
import { ConnectionWriteError } from "../store-write-error";

export type ConnectionAuthRow = {
  id: string;
  studioId: string;
  practitionerId: string;
  connectionStatus: "disconnected" | "connected" | "reconnect_required" | "revoked" | "error";
  grantedScopes: string[];
  writeCalendarId: string | null;
  isStudioCalendarOwner: boolean;
  tokenExpiresAt: string | null;
  destinationMode: string | null;
};

export class RefreshSecretReadError extends Error {
  constructor() {
    super("refresh secret read failed");
    this.name = "RefreshSecretReadError";
  }
}

export interface ConnectionStore {
  loadConnection(connectionId: string, studioId: string): Promise<ConnectionAuthRow | null>;
  loadRefreshCiphertext(connectionId: string, studioId: string): Promise<string | null>;
  storeRotatedToken(args: {
    connectionId: string;
    studioId: string;
    encryptedRefreshToken: string;
    refreshTokenLast4: string;
    encryptionKeyVersion: number;
  }): Promise<void>;
  touchTokenExpiry(connectionId: string, studioId: string, expiresAtIso: string): Promise<void>;
  markReconnectRequired(connectionId: string, studioId: string, code: string): Promise<void>;
}

export interface TokenCrypto {
  encrypt(raw: string): { ok: true; ciphertext: string; keyVersion: number; last4: string } | { ok: false; reason: string };
  decrypt(blob: string | null): { ok: true; secret: string } | { ok: false; reason: string };
}

export interface RefreshCoordinator {
  runExclusive<T>(connectionId: string, fn: () => Promise<T>): Promise<T>;
}

export const inProcessOnlyCoordinator: RefreshCoordinator = {
  async runExclusive(_connectionId, fn) {
    return fn();
  },
};

export type TokenResult =
  | { ok: true; accessToken: string; connection: ConnectionAuthRow }
  | { ok: false; kind: "reconnect_required" | "insufficient_scope" | "transient"; code: string; retryAfterSeconds?: number };

export type TokenManagerDeps = {
  store: ConnectionStore;
  crypto: TokenCrypto;
  client: Pick<GoogleRestClient, "refreshToken">;
  cache: AccessTokenCache;
  coordinator?: RefreshCoordinator;
  now?: () => number;
  skewMs?: number;
};

export type TokenManager = {
  ensureAccessToken(connectionId: string, studioId: string): Promise<TokenResult>;
};

export function createTokenManager(deps: TokenManagerDeps): TokenManager {
  const now = deps.now ?? Date.now;
  const skewMs = deps.skewMs ?? DEFAULT_EXPIRY_SKEW_MS;
  const coordinator = deps.coordinator ?? inProcessOnlyCoordinator;
  const inflight = new Map<string, Promise<TokenResult>>();

  async function markOrLog(connectionId: string, studioId: string, code: string): Promise<void> {
    try {
      await deps.store.markReconnectRequired(connectionId, studioId, code);
    } catch (e) {
      if (!(e instanceof ConnectionWriteError)) throw e;
      console.error(`google_calendar_error:token_refresh:${e.step}`);
    }
  }

  async function refreshUnderLock(connectionId: string, studioId: string): Promise<TokenResult> {
    const cachedInLock = deps.cache.get(connectionId, now(), skewMs);
    const conn = await deps.store.loadConnection(connectionId, studioId);
    if (!conn) return { ok: false, kind: "transient", code: "connection_missing" };
    if (cachedInLock) return { ok: true, accessToken: cachedInLock, connection: conn };

    if (conn.connectionStatus === "reconnect_required" || conn.connectionStatus === "revoked") {
      deps.cache.clear(connectionId);
      return { ok: false, kind: "reconnect_required", code: `connection_${conn.connectionStatus}` };
    }

    let cipher: string | null;
    try {
      cipher = await deps.store.loadRefreshCiphertext(connectionId, studioId);
    } catch (e) {
      if (e instanceof RefreshSecretReadError) {
        return { ok: false, kind: "transient", code: "refresh_secret_read_error" };
      }
      throw e;
    }
    if (!cipher) {
      await markOrLog(connectionId, studioId, "no_refresh_token");
      deps.cache.clear(connectionId);
      return { ok: false, kind: "reconnect_required", code: "no_refresh_token" };
    }
    const dec = deps.crypto.decrypt(cipher);
    if (!dec.ok) {
      await markOrLog(connectionId, studioId, "decrypt_failed");
      deps.cache.clear(connectionId);
      return { ok: false, kind: "reconnect_required", code: "decrypt_failed" };
    }

    const refreshed = await deps.client.refreshToken(dec.secret);
    if (!refreshed.ok) {
      const e = refreshed.error;
      if (e.kind === "invalid_grant") {
        await markOrLog(connectionId, studioId, "invalid_grant");
        deps.cache.clear(connectionId);
        return { ok: false, kind: "reconnect_required", code: "invalid_grant" };
      }
      if (e.kind === "insufficient_scope") {
        return { ok: false, kind: "insufficient_scope", code: e.code };
      }
      return {
        ok: false,
        kind: "transient",
        code: e.code,
        retryAfterSeconds: e.retryAfterSeconds ?? undefined,
      };
    }

    if (refreshed.rotatedRefreshToken) {
      const enc = deps.crypto.encrypt(refreshed.rotatedRefreshToken);
      if (!enc.ok) {
        deps.cache.clear(connectionId);
        return { ok: false, kind: "transient", code: "rotation_encrypt_failed" };
      }
      try {
        await deps.store.storeRotatedToken({
          connectionId,
          studioId,
          encryptedRefreshToken: enc.ciphertext,
          refreshTokenLast4: enc.last4,
          encryptionKeyVersion: enc.keyVersion,
        });
      } catch (e) {
        if (!(e instanceof ConnectionWriteError)) throw e;
        console.error(`google_calendar_error:token_refresh:${e.step}`);
        deps.cache.clear(connectionId);
        return { ok: false, kind: "transient", code: "rotation_store_failed" };
      }
    }

    const expiresAtMs = now() + refreshed.expiresInSeconds * 1000;
    try {
      await deps.store.touchTokenExpiry(connectionId, studioId, new Date(expiresAtMs).toISOString());
    } catch (e) {
      if (!(e instanceof ConnectionWriteError)) throw e;
      console.error(`google_calendar_error:token_refresh:${e.step}`);
    }
    deps.cache.set(connectionId, refreshed.accessToken, expiresAtMs);
    return { ok: true, accessToken: refreshed.accessToken, connection: conn };
  }

  return {
    async ensureAccessToken(connectionId, studioId) {
      const cached = deps.cache.get(connectionId, now(), skewMs);
      if (cached) {
        const conn = await deps.store.loadConnection(connectionId, studioId);
        if (conn) return { ok: true, accessToken: cached, connection: conn };
        deps.cache.clear(connectionId);
      }
      const existing = inflight.get(connectionId);
      if (existing) return existing;
      const p = coordinator
        .runExclusive(connectionId, () => refreshUnderLock(connectionId, studioId))
        .catch((): TokenResult => ({ ok: false, kind: "transient", code: "refresh_lock_error" }));
      inflight.set(connectionId, p);
      try {
        return await p;
      } finally {
        inflight.delete(connectionId);
      }
    },
  };
}
