import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = readFileSync(
  join(process.cwd(), "app/api/google-calendar/oauth/callback/route.ts"),
  "utf8",
);

const PERSIST_CALL = SRC.indexOf("await persistConnectedFromCallback(");

describe("callback boundary — state consumed before persist", () => {
  it("consumes the single-use OAuth state", () => {
    expect(SRC).toMatch(/consumeOAuthState\(\{ state, nonce, userId: user\.id \}\)/);
  });
  it("the credential replacement has exactly one call site", () => {
    expect(PERSIST_CALL).toBeGreaterThan(-1);
    const callSites = SRC.split("await persistConnectedFromCallback(").length - 1;
    expect(callSites).toBe(1);
  });
  it("consumeOAuthState runs BEFORE the credential replacement", () => {
    expect(SRC.indexOf("consumeOAuthState(")).toBeGreaterThan(-1);
    expect(SRC.indexOf("consumeOAuthState(")).toBeLessThan(PERSIST_CALL);
  });
});

describe("callback boundary — uses the exact destination-scope helpers", () => {
  it("normalizes the granted scopes from the token response (primary) with a tokeninfo fallback", () => {
    expect(SRC).toMatch(/grantedScopes = normalizeGrantedScopes\(token\.grantedScopes\)/);
    expect(SRC).toMatch(/grantedScopes\.length === 0[\s\S]{0,120}fetchTokenInfoScopes/);
  });
});

describe("callback boundary — boundMode / destination_changed gate", () => {
  it("has a boundMode branch returning destination_changed when the mode differs", () => {
    expect(SRC).toMatch(/const boundMode = consumed\.destinationMode/);
    expect(SRC).toMatch(/existing\.destinationMode !== boundMode/);
    expect(SRC).toMatch(/"destination_changed"/);
  });
  it("destination_changed is returned BEFORE the credential replacement (pre-replacement)", () => {
    const idx = SRC.indexOf('"destination_changed"');
    expect(idx).toBeGreaterThan(-1);
    expect(idx).toBeLessThan(PERSIST_CALL);
  });
});

describe("callback boundary — partial/wrong-scope grant is pre-replacement", () => {
  it("returns event_scope_not_granted when the exact destination scope is missing", () => {
    expect(SRC).toMatch(/!hasRequiredEventScopes\(boundMode, grantedScopes\)/);
    expect(SRC).toMatch(/"event_scope_not_granted"/);
  });
  it("event_scope_not_granted is returned BEFORE the credential replacement (no persist)", () => {
    const idx = SRC.indexOf('"event_scope_not_granted"');
    expect(idx).toBeGreaterThan(-1);
    expect(idx).toBeLessThan(PERSIST_CALL);
  });
});

describe("callback boundary — account-switch protection", () => {
  it("rejects a returned identity that differs from the stored account => account_mismatch", () => {
    expect(SRC).toMatch(/existingAccountId !== null && existingAccountId !== info\.sub/);
    expect(SRC).toMatch(/"account_mismatch"/);
  });
  it("account_mismatch is returned BEFORE the credential replacement (never overwrite)", () => {
    const idx = SRC.indexOf('"account_mismatch"');
    expect(idx).toBeGreaterThan(-1);
    expect(idx).toBeLessThan(PERSIST_CALL);
  });
});

describe("callback boundary — no event I/O", () => {
  it("does NOT enqueue, sync, or write any Google event (setup only)", () => {
    expect(SRC).not.toMatch(/calendar_sync_outbox|calendar_event_links|events\.(insert|patch|delete)/);
  });
});
