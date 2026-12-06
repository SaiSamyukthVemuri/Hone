import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { hashFingerprint } from "@/lib/portal/tokens";

const REPO_ROOT = path.resolve(__dirname, "../../..");

function read(rel: string): string {
  return readFileSync(path.join(REPO_ROOT, rel), "utf8");
}

const ACTIONS = read("app/book/[slug]/actions.ts");

function logCall(event: string): string {
  const re = new RegExp(
    `logInternalBookingError\\("${event}",\\s*\\{[\\s\\S]*?\\}\\);`,
  );
  return ACTIONS.match(re)?.[0] ?? "";
}

const ALL_LOG_CALLS = [
  ...ACTIONS.matchAll(/logInternalBookingError\("[\s\S]*?\}\);/g),
  ...ACTIONS.matchAll(/logInternalBookingError\(event,[\s\S]*?\}\);/g),
].map((m) => m[0]);

describe("public booking action imports the reused fingerprint helper", () => {
  it("imports hashFingerprint from the portal tokens module", () => {
    expect(ACTIONS).toMatch(
      /import \{ hashFingerprint \} from "@\/lib\/portal\/tokens"/,
    );
  });
});

describe("public_booking_archived_client_collision logs no raw PII", () => {
  const block = logCall("public_booking_archived_client_collision");

  it("call site still exists", () => {
    expect(block).not.toBe("");
  });

  it("does NOT log the raw normalized email as a payload field", () => {
    expect(block).not.toMatch(/\bnormalizedEmail\s*[,}]/);
  });

  it("does NOT log the archived client UUID", () => {
    expect(block).not.toContain("archivedClientId");
    expect(block).not.toContain("winner.id");
  });

  it("logs a salted emailFingerprint instead", () => {
    expect(block).toContain(
      "emailFingerprint: hashFingerprint(normalizedEmail)",
    );
  });

  it("flags the collision with a non-identifying boolean + studioId", () => {
    expect(block).toContain("archivedClientCollision: true");
    expect(block).toContain("studioId: studio.id");
  });
});

describe("public_booking_client_not_resolved logs no raw PII", () => {
  const block = logCall("public_booking_client_not_resolved");

  it("call site still exists", () => {
    expect(block).not.toBe("");
  });

  it("does NOT log the raw normalized email as a payload field", () => {
    expect(block).not.toMatch(/\bnormalizedEmail\s*[,}]/);
  });

  it("does NOT log the raw Postgres error message", () => {
    expect(block).not.toMatch(/\bmessage\s*:/);
  });

  it("keeps the sqlstate code, studioId, and a salted emailFingerprint", () => {
    expect(block).toContain('code: failureCode(null, rawCommandResult, "none")');
    expect(block).toContain("studioId: studio.id");
    expect(block).toContain(
      "emailFingerprint: hashFingerprint(normalizedEmail)",
    );
  });
});

describe("every public booking log payload is PII-minimized", () => {
  const ALLOWED_PAYLOAD_KEYS = new Set([
    "code", // Postgres sqlstate — low-cardinality, non-PII
    "studioId", // tenant id (already logged historically)
    "emailFingerprint", // salted SHA-256 of the normalized email
    "archivedClientCollision", // non-identifying boolean discriminator
    "appointmentId", // opaque UUID the studio already owns; no PII
    "errorClass", // the error's CLASS only ("TypeError"), never its message
    "invitationId", // the spent invitation (already logged by the P3-A path)
    "entryId", // the waitlist entry whose status failed to move
  ]);

  function payloadKeys(block: string): string[] {
    const body = block.slice(block.indexOf("{") + 1, block.lastIndexOf("}"));
    return [...body.matchAll(/(\w+)\s*:/g)].map((m) => m[1]);
  }

  it("finds the known booking log call sites", () => {
    expect(ALL_LOG_CALLS.length).toBeGreaterThanOrEqual(8);
  });

  it("only ever logs allowlisted payload keys (catches any new field)", () => {
    for (const block of ALL_LOG_CALLS) {
      for (const key of payloadKeys(block)) {
        expect(
          ALLOWED_PAYLOAD_KEYS.has(key),
          `Unexpected key "${key}" in a public booking log payload — if it is safe, add it to ALLOWED_PAYLOAD_KEYS; if it is PII, remove it:\n${block}`,
        ).toBe(true);
      }
    }
  });

  it("never logs a raw email (raw, normalized, or any email-ish key)", () => {
    for (const block of ALL_LOG_CALLS) {
      expect(block, block).not.toMatch(/\bnormalizedEmail\s*[,}]/);
      expect(block, block).not.toMatch(/:\s*normalizedEmail\b/);
      expect(block, block).not.toMatch(/:\s*email\b/);
      const emailish = [...block.matchAll(/\b(\w*[eE]mail\w*)\s*[:,}]/g)]
        .map((m) => m[1])
        .filter((k) => k !== "emailFingerprint" && k !== "normalizedEmail");
      expect(emailish, block).toEqual([]);
    }
  });

  it("never logs a client UUID identifier", () => {
    for (const block of ALL_LOG_CALLS) {
      expect(block, block).not.toContain("archivedClientId");
      expect(block, block).not.toMatch(/\bclient[A-Z_]?\w*[iI]d\b/);
      expect(block, block).not.toContain("winner.id");
    }
  });

  it("never logs a raw DB error message/details/hint", () => {
    for (const block of ALL_LOG_CALLS) {
      expect(block, block).not.toMatch(/\b(message|details|hint)\s*[:,}]/);
      expect(block, block).not.toMatch(/\.\s*(message|details|hint)\b/);
    }
  });

  it("never logs raw phone, name, notes, or tokens (key OR shorthand)", () => {
    for (const block of ALL_LOG_CALLS) {
      expect(block, block).not.toMatch(/\b\w*[pP]hone\w*\s*[:,}]/);
      expect(block, block).not.toMatch(/\b\w*[nN]ame\w*\s*[:,}]/);
      expect(block, block).not.toMatch(/\bnotes\s*[:,}]/);
      expect(block, block).not.toMatch(
        /\b(cancellation_token|appointmentToken|token_hash|cancellation_token_hash)\b/,
      );
    }
  });
});

describe("emailFingerprint contract (hashFingerprint)", () => {
  const SAMPLE = "client@example.com";

  it("is deterministic for the same normalized email", () => {
    expect(hashFingerprint(SAMPLE)).toBe(hashFingerprint(SAMPLE));
  });

  it("never equals the raw email and is 64-char lowercase hex", () => {
    const fp = hashFingerprint(SAMPLE);
    expect(fp).not.toBeNull();
    expect(fp).not.toContain(SAMPLE);
    expect(fp).toMatch(/^[a-f0-9]{64}$/);
  });

  it("distinguishes different emails", () => {
    expect(hashFingerprint("a@example.com")).not.toBe(
      hashFingerprint("b@example.com"),
    );
  });

  it("returns null for empty/missing input (so an absent email logs null)", () => {
    expect(hashFingerprint("")).toBeNull();
    expect(hashFingerprint(null)).toBeNull();
    expect(hashFingerprint(undefined)).toBeNull();
  });
});
