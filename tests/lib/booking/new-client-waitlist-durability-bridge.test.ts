import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));

const {
  resolveAdmission,
  newClientMayJoinWaitlist,
  newClientAdmissionIsCutOver,
} = await import("@/lib/booking/new-client-admission");
const { newClientWaitlistCommitIsDurable } = await import(
  "@/lib/booking/new-client-waitlist-durability-bridge"
);
const { NEW_CLIENT_WAITLIST_SLUGS_ENV, NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV } =
  await import("@/lib/booking/new-client-waitlist");

const SLUG = "a-studio";

function env(gate: string | undefined, durable: string | undefined) {
  if (gate === undefined) delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
  else process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV] = gate;
  if (durable === undefined)
    delete process.env[NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV];
  else process.env[NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV] = durable;
}

function admission(storedMode: string | null, setAt: string | null = null) {
  return resolveAdmission({
    storedMode,
    storedSetAt: setAt,
    readFailed: false,
    studioSlug: SLUG,
  });
}

const CHOSEN = "2026-09-30T12:00:00.000Z";

const ORIGINAL_GATE = process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
const ORIGINAL_DURABLE = process.env[NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV];

beforeEach(() => env(undefined, undefined));
afterEach(() => env(ORIGINAL_GATE, ORIGINAL_DURABLE));

describe("legacy bridge — the commit point a deploy must not move", () => {
  it("gate OFF / durable OFF: ordinary booking, unchanged", () => {
    env(undefined, undefined);
    const a = admission(null);
    expect(a).toEqual({ ok: true, mode: "open", source: "legacy_bridge" });
    expect(newClientMayJoinWaitlist(a)).toBe(false);
    expect(newClientWaitlistCommitIsDurable(a, SLUG)).toBe(false);
  });

  it("gate ON / durable OFF: the join is permitted and commits by EMAIL, as today", () => {
    env(SLUG, undefined);
    const a = admission(null);
    expect(a).toEqual({ ok: true, mode: "waitlist", source: "legacy_bridge" });
    expect(newClientMayJoinWaitlist(a)).toBe(true);
    expect(
      newClientWaitlistCommitIsDurable(a, SLUG),
      "a deploy must not move this studio to the durable path",
    ).toBe(false);
  });

  it("gate ON / durable ON: durable join", () => {
    env(SLUG, SLUG);
    const a = admission(null);
    expect(a).toEqual({ ok: true, mode: "waitlist", source: "legacy_bridge" });
    expect(newClientMayJoinWaitlist(a)).toBe(true);
    expect(newClientWaitlistCommitIsDurable(a, SLUG)).toBe(true);
  });
});

describe("persisted authority — what a cutover actually buys", () => {
  it("persisted WAITLIST is durable whatever the legacy durable list says", () => {
    for (const durable of [undefined, "", "   ", "other-studio", SLUG]) {
      env(SLUG, durable);
      const a = admission("waitlist", CHOSEN);
      expect(a).toEqual({ ok: true, mode: "waitlist", source: "persisted" });
      expect(
        newClientWaitlistCommitIsDurable(a, SLUG),
        `durable list ${JSON.stringify(durable)} must not gate a cut-over studio`,
      ).toBe(true);
    }
  });

  it("persisted CLOSED: no join, and nothing to commit", () => {
    env(SLUG, SLUG);
    const a = admission("closed", CHOSEN);
    expect(a).toEqual({ ok: true, mode: "closed", source: "persisted" });
    expect(newClientMayJoinWaitlist(a)).toBe(false);
    expect(newClientWaitlistCommitIsDurable(a, SLUG)).toBe(false);
  });

  it("UNKNOWN: no join, and nothing to commit", () => {
    env(SLUG, SLUG);
    const a = resolveAdmission({
      storedMode: null,
      storedSetAt: null,
      readFailed: true,
      studioSlug: SLUG,
    });
    expect(a).toEqual({ ok: false });
    expect(newClientMayJoinWaitlist(a)).toBe(false);
    expect(newClientWaitlistCommitIsDurable(a, SLUG)).toBe(false);
  });
});

describe("the migration cannot be faked by editing env", () => {
  it("dropping the durable slug BEFORE cutover is not a completed migration", () => {
    env(SLUG, SLUG);
    const before = admission(null);
    expect(newClientAdmissionIsCutOver(before)).toBe(false);
    expect(newClientWaitlistCommitIsDurable(before, SLUG)).toBe(true);

    env(SLUG, undefined);
    const after = admission(null);
    expect(
      newClientAdmissionIsCutOver(after),
      "an env edit is not a cutover",
    ).toBe(false);
    expect(after.ok && after.source).toBe("legacy_bridge");
    expect(newClientWaitlistCommitIsDurable(after, SLUG)).toBe(false);
  });

  it("after a real cutover, removing legacy durable authority keeps it durable", () => {
    env(SLUG, undefined);

    const bridged = admission(null);
    const cutOver = admission("waitlist", CHOSEN);

    expect(bridged.ok && bridged.mode).toBe("waitlist");
    expect(cutOver.ok && cutOver.mode).toBe("waitlist");

    expect(newClientAdmissionIsCutOver(bridged)).toBe(false);
    expect(newClientAdmissionIsCutOver(cutOver)).toBe(true);

    expect(newClientWaitlistCommitIsDurable(bridged, SLUG)).toBe(false);
    expect(
      newClientWaitlistCommitIsDurable(cutOver, SLUG),
      "a cut-over studio must never fall back to email-only",
    ).toBe(true);
  });

  it("the legacy durable list is read from ONE place, so it has a deletion point", async () => {
    const { execSync } = await import("node:child_process");
    const readers = Array.from(
      new Set(
        execSync(
          "git grep -n isNewClientWaitlistDurableEnabled -- 'lib' 'app' || true",
          { cwd: process.cwd() },
        )
          .toString()
          .trim()
          .split("\n")
          .filter(Boolean)
          .filter((line) => {
            const text = line.split(":").slice(2).join(":").trim();
            if (text.startsWith("*") || text.startsWith("//")) return false;
            return text.includes("isNewClientWaitlistDurableEnabled(");
          })
          .map((line) => line.split(":")[0]),
      ),
    ).sort();

    expect(readers).toEqual([
      "lib/booking/new-client-waitlist-durability-bridge.ts",
      "lib/booking/new-client-waitlist.ts",
    ]);
  });
});
