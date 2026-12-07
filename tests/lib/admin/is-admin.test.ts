import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// lib/admin.ts isAdmin: platform-admin authority is keyed on verified account
// ids. With ADMIN_USER_IDS set, the auth user's id AND email must both be
// listed. With it unset, the email allowlist alone decides (unchanged).
// The module holds one-time log flags, so each test loads a fresh copy.

const OPERATOR_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const OPERATOR_EMAIL = "operator@platform.test";

async function load() {
  vi.resetModules();
  return import("@/lib/admin");
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("ADMIN_EMAILS", `${OPERATOR_EMAIL},second@platform.test`);
  vi.stubEnv("ADMIN_USER_IDS", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  warn.mockRestore();
  error.mockRestore();
});

describe("ADMIN_USER_IDS set: id and email must both be listed", () => {
  beforeEach(() => {
    vi.stubEnv("ADMIN_USER_IDS", ` ${OPERATOR_ID.toUpperCase()} `);
  });

  it("listed id + listed email -> admin (case-insensitive on both)", async () => {
    const { isAdmin } = await load();
    expect(isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL })).toBe(true);
    expect(isAdmin({ id: OPERATOR_ID.toUpperCase(), email: OPERATOR_EMAIL.toUpperCase() })).toBe(true);
  });

  it("listed email under a different account id -> not admin", async () => {
    const { isAdmin } = await load();
    expect(isAdmin({ id: OTHER_ID, email: OPERATOR_EMAIL })).toBe(false);
  });

  it("listed id whose email is not in ADMIN_EMAILS -> not admin", async () => {
    const { isAdmin } = await load();
    expect(isAdmin({ id: OPERATOR_ID, email: "someone-else@platform.test" })).toBe(false);
    expect(isAdmin({ id: OPERATOR_ID, email: null })).toBe(false);
    expect(isAdmin({ id: OPERATOR_ID })).toBe(false);
  });

  it("listed id with ADMIN_EMAILS empty in production -> not admin", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ADMIN_EMAILS", "");
    const { isAdmin } = await load();
    expect(isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL })).toBe(false);
  });

  it("malformed entries are ignored; valid ones still apply", async () => {
    vi.stubEnv("ADMIN_USER_IDS", `not-a-uuid, ${OPERATOR_ID}x ,,${OPERATOR_EMAIL}, ${OTHER_ID}`);
    const { isAdmin, parseAdminUserIds } = await load();
    expect(parseAdminUserIds(process.env.ADMIN_USER_IDS)).toEqual([OTHER_ID]);
    expect(isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL })).toBe(false);
    vi.stubEnv("ADMIN_EMAILS", `${OPERATOR_EMAIL},other@platform.test`);
    expect(isAdmin({ id: OTHER_ID, email: "other@platform.test" })).toBe(true);
  });

  it("a value with no valid id denies everyone and never falls back to email-only", async () => {
    vi.stubEnv("ADMIN_USER_IDS", "not-a-uuid,also-bad");
    const { isAdmin } = await load();
    expect(isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL })).toBe(false);
    expect(isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL })).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = String(warn.mock.calls[0][0]);
    expect(JSON.parse(logged).event).toBe("admin_user_ids_invalid");
    expect(logged).not.toContain(OPERATOR_EMAIL);
    expect(logged).not.toContain("not-a-uuid");
  });

  it("logs nothing when ids are configured and valid", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { isAdmin } = await load();
    isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("ADMIN_USER_IDS unset: email allowlist alone (unchanged behaviour)", () => {
  it("listed email -> admin, whatever the id", async () => {
    const { isAdmin } = await load();
    expect(isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL })).toBe(true);
    expect(isAdmin({ id: OTHER_ID, email: OPERATOR_EMAIL.toUpperCase() })).toBe(true);
    expect(isAdmin({ id: OTHER_ID, email: "nobody@platform.test" })).toBe(false);
  });

  it("blank or separator-only ADMIN_USER_IDS counts as unset", async () => {
    vi.stubEnv("ADMIN_USER_IDS", " , ,");
    const { isAdmin } = await load();
    expect(isAdmin({ id: OTHER_ID, email: OPERATOR_EMAIL })).toBe(true);
  });

  it("no user, no id or no email -> not admin", async () => {
    const { isAdmin } = await load();
    expect(isAdmin(null)).toBe(false);
    expect(isAdmin(undefined)).toBe(false);
    expect(isAdmin({ id: "", email: OPERATOR_EMAIL })).toBe(false);
    expect(isAdmin({ id: OPERATOR_ID, email: null })).toBe(false);
  });

  it("production + empty ADMIN_EMAILS -> nobody is admin", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ADMIN_EMAILS", "");
    const { isAdmin } = await load();
    expect(isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL })).toBe(false);
  });

  it("production logs one sanitized warning that the id allowlist is not configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { isAdmin } = await load();
    expect(isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL })).toBe(true);
    isAdmin({ id: OTHER_ID, email: "second@platform.test" });
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = String(warn.mock.calls[0][0]);
    expect(JSON.parse(logged).event).toBe("admin_user_ids_missing_in_production");
    expect(logged).not.toContain(OPERATOR_EMAIL);
    expect(logged).not.toContain(OPERATOR_ID);
  });

  it("non-production does not log the missing-ids warning", async () => {
    vi.stubEnv("NODE_ENV", "test");
    const { isAdmin } = await load();
    isAdmin({ id: OPERATOR_ID, email: OPERATOR_EMAIL });
    expect(warn).not.toHaveBeenCalled();
  });
});
