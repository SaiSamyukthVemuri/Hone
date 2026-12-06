import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { revalidatePath } from "next/cache";
import {
  addWaitlistEntryAction,
  importLegacyWaitlistEntryAction,
  setWaitlistAvailabilityAction,
} from "@/app/(app)/settings/waitlist/profile-actions";
import { studioLocalDateInstant } from "@/lib/waitlist/studio-local-date";
import { localDateString, localTimeString } from "@/lib/booking/tz";

const STUDIO = "11111111-1111-1111-1111-111111111111";
const ACTOR = "22222222-2222-2222-2222-222222222222";
const ENTRY = "33333333-3333-3333-3333-333333333333";
const FOREIGN_STUDIO = "99999999-9999-9999-9999-999999999999";

type RpcCall = { name: string; args: Record<string, unknown> };
let calls: RpcCall[] = [];
let tableTouches: string[] = [];
let errors: string[] = [];

function arrangeRpc(reply: { data?: unknown; error?: { code?: string } | null }) {
  vi.mocked(createAdminClient).mockReturnValue({
    from: (table: string) => {
      tableTouches.push(table);
      throw new Error(`the waitlist profile action must not touch tables directly: ${table}`);
    },
    rpc: (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve({ data: reply.data ?? null, error: reply.error ?? null });
    },
  } as unknown as ReturnType<typeof createAdminClient>);
}

function arrangeActor(
  role: "owner" | "member" = "owner",
  userId: string | null = ACTOR,
  timezone: string | null = "America/Toronto",
) {
  vi.mocked(getCurrentPractitionerWithStudio).mockResolvedValue({
    practitioner: { role, user_id: userId },
    studio: { id: STUDIO, timezone },
  } as unknown as Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>);
}

function rows(result: string) {
  return [{ result, entry_id: ENTRY }];
}

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  calls = [];
  tableTouches = [];
  errors = [];
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => {
    errors.push(a.map(String).join(" "));
  });
  arrangeActor();
});

describe("stated availability", () => {
  it("calls 0193's command with a SERVER-DERIVED tenant and actor", async () => {
    arrangeRpc({ data: "stated" });
    const res = await setWaitlistAvailabilityAction(
      form({ entry_id: ENTRY, preference: "weekends" }),
    );

    expect(res).toEqual({ ok: true });
    expect(calls).toEqual([
      {
        name: "set_waitlist_entry_availability",
        args: {
          p_studio_id: STUDIO,
          p_entry_id: ENTRY,
          p_actor_user_id: ACTOR,
          p_preference: "weekends",
        },
      },
    ]);
    expect(tableTouches).toEqual([]);
    expect(revalidatePath).toHaveBeenCalledWith("/waitlist");
  });

  it("IGNORES a browser-supplied studio or actor", async () => {
    arrangeRpc({ data: "stated" });
    await setWaitlistAvailabilityAction(
      form({
        entry_id: ENTRY,
        preference: "weekdays",
        studio_id: FOREIGN_STUDIO,
        p_studio_id: FOREIGN_STUDIO,
        actor_user_id: FOREIGN_STUDIO,
      }),
    );
    expect(calls[0].args.p_studio_id).toBe(STUDIO);
    expect(calls[0].args.p_actor_user_id).toBe(ACTOR);
    expect(JSON.stringify(calls[0].args)).not.toContain(FOREIGN_STUDIO);
  });

  it("treats all THREE success codes as recorded", async () => {
    for (const code of ["stated", "changed", "confirmed"]) {
      arrangeRpc({ data: code });
      const res = await setWaitlistAvailabilityAction(
        form({ entry_id: ENTRY, preference: "both" }),
      );
      expect(res, `code ${code}`).toEqual({ ok: true });
    }
  });

  it("refuses a preference outside the three, WITHOUT calling the command", async () => {
    arrangeRpc({ data: "stated" });
    const res = await setWaitlistAvailabilityAction(
      form({ entry_id: ENTRY, preference: "alternate tuesdays" }),
    );
    expect(res.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("refuses an EMPTY preference rather than defaulting one", async () => {
    arrangeRpc({ data: "stated" });
    const res = await setWaitlistAvailabilityAction(form({ entry_id: ENTRY, preference: "" }));
    expect(res.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("a member is refused before the command is reached", async () => {
    arrangeActor("member");
    arrangeRpc({ data: "stated" });
    const res = await setWaitlistAvailabilityAction(
      form({ entry_id: ENTRY, preference: "both" }),
    );
    expect(res.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("puts NO internal code in front of a practitioner", async () => {
    for (const code of ["entry_not_found", "entry_closed", "not_owner", "invalid_input"]) {
      arrangeRpc({ data: code });
      const res = await setWaitlistAvailabilityAction(
        form({ entry_id: ENTRY, preference: "both" }),
      );
      expect(res.ok, `code ${code}`).toBe(false);
      if (!res.ok) {
        expect(res.message, `code ${code} leaked`).not.toContain(code);
        expect(res.message.length).toBeGreaterThan(0);
      }
    }
  });

  it("an unrecognised code is still a refusal, not a success", async () => {
    arrangeRpc({ data: "some_future_code" });
    const res = await setWaitlistAvailabilityAction(
      form({ entry_id: ENTRY, preference: "both" }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).not.toContain("some_future_code");
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("manual entry", () => {
  it("calls 0193's command and CANNOT supply a joined_at", async () => {
    arrangeRpc({ data: rows("created") });
    const res = await addWaitlistEntryAction(
      form({ name: "Jo Smith", email: "jo@example.com", phone: "555 0100", preference: "weekdays" }),
    );

    expect(res).toEqual({ ok: true });
    expect(calls[0].name).toBe("create_practitioner_waitlist_entry");
    expect(calls[0].args).toEqual({
      p_studio_id: STUDIO,
      p_actor_user_id: ACTOR,
      p_name: "Jo Smith",
      p_email: "jo@example.com",
      p_phone: "555 0100",
      p_preference: "weekdays",
    });
    expect(Object.keys(calls[0].args)).not.toContain("p_joined_at");
    expect(tableTouches).toEqual([]);
  });

  it("an omitted preference stays NULL — never 'both'", async () => {
    arrangeRpc({ data: rows("created") });
    await addWaitlistEntryAction(form({ name: "Jo", email: "jo@example.com" }));
    expect(calls[0].args.p_preference).toBeNull();
    expect(calls[0].args.p_phone).toBeNull();
  });

  it("refuses a blank name or email without calling the command", async () => {
    arrangeRpc({ data: rows("created") });
    for (const fields of [
      { name: "  ", email: "jo@example.com" },
      { name: "Jo", email: "   " },
      { name: "Jo" },
    ]) {
      const res = await addWaitlistEntryAction(form(fields as Record<string, string>));
      expect(res.ok).toBe(false);
    }
    expect(calls).toEqual([]);
  });

  it("reads a TABLE-shaped refusal as a refusal, not a success", async () => {
    arrangeRpc({ data: rows("already_waiting") });
    const res = await addWaitlistEntryAction(form({ name: "Jo", email: "jo@example.com" }));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.message).toContain("already waiting");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("an empty result set is a refusal", async () => {
    arrangeRpc({ data: [] });
    const res = await addWaitlistEntryAction(form({ name: "Jo", email: "jo@example.com" }));
    expect(res.ok).toBe(false);
  });

  it("a transport error is a refusal and is logged WITHOUT the person's details", async () => {
    arrangeRpc({ data: null, error: { code: "PGRST301" } });
    const res = await addWaitlistEntryAction(
      form({ name: "Jo Smith", email: "jo@example.com", phone: "555 0100" }),
    );
    expect(res.ok).toBe(false);
    const log = errors.join("\n");
    expect(log).toContain("waitlist_manual_entry_failed");
    expect(log).not.toContain("Jo Smith");
    expect(log).not.toContain("jo@example.com");
    expect(log).not.toContain("555 0100");
  });
});

describe("legacy import", () => {
  it("sends the supplied date under operator_supplied provenance", async () => {
    arrangeRpc({ data: rows("imported") });
    const res = await importLegacyWaitlistEntryAction(
      form({
        name: "Ada",
        email: "ada@example.com",
        provenance: "operator_supplied",
        joined_at: "2025-03-04",
      }),
    );

    expect(res).toEqual({ ok: true });
    expect(calls[0].name).toBe("import_legacy_waitlist_entry");
    expect(calls[0].args.p_provenance).toBe("operator_supplied");
    expect(calls[0].args.p_joined_at).toBe("2025-03-04T05:00:00.000Z");
    expect(localDateString(new Date(String(calls[0].args.p_joined_at)), "America/Toronto")).toBe(
      "2025-03-04",
    );
  });

  it("under UNKNOWN provenance it sends NO date, even when the field is filled", async () => {
    arrangeRpc({ data: rows("imported") });
    await importLegacyWaitlistEntryAction(
      form({
        name: "Ada",
        email: "ada@example.com",
        provenance: "unknown",
        joined_at: "2025-03-04",
      }),
    );
    expect(calls[0].args.p_provenance).toBe("unknown");
    expect(calls[0].args.p_joined_at).toBeNull();
  });

  it("refuses to offer 'form' provenance at all", async () => {
    arrangeRpc({ data: rows("imported") });
    const res = await importLegacyWaitlistEntryAction(
      form({ name: "Ada", email: "ada@example.com", provenance: "form", joined_at: "2025-03-04" }),
    );
    expect(res.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("requires a date when the studio says it has one", async () => {
    arrangeRpc({ data: rows("imported") });
    const res = await importLegacyWaitlistEntryAction(
      form({ name: "Ada", email: "ada@example.com", provenance: "operator_supplied" }),
    );
    expect(res.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("requires a provenance — a blank answer is not 'unknown'", async () => {
    arrangeRpc({ data: rows("imported") });
    const res = await importLegacyWaitlistEntryAction(
      form({ name: "Ada", email: "ada@example.com" }),
    );
    expect(res.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("explains a future date in the studio's language", async () => {
    arrangeRpc({ data: rows("joined_at_in_future") });
    const res = await importLegacyWaitlistEntryAction(
      form({
        name: "Ada",
        email: "ada@example.com",
        provenance: "operator_supplied",
        joined_at: "2099-01-01",
      }),
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.message).toContain("future");
      expect(res.message).not.toContain("joined_at_in_future");
    }
  });

  it("a member is refused before the command is reached", async () => {
    arrangeActor("member");
    arrangeRpc({ data: rows("imported") });
    const res = await importLegacyWaitlistEntryAction(
      form({ name: "Ada", email: "ada@example.com", provenance: "unknown" }),
    );
    expect(res.ok).toBe(false);
    expect(calls).toEqual([]);
  });

  it("a practitioner with no user_id is refused rather than sending null", async () => {
    arrangeActor("owner", null);
    arrangeRpc({ data: rows("imported") });
    const res = await importLegacyWaitlistEntryAction(
      form({ name: "Ada", email: "ada@example.com", provenance: "unknown" }),
    );
    expect(res.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("source contract", () => {
  const src = readFileSync(
    join(process.cwd(), "app/(app)/settings/waitlist/profile-actions.ts"),
    "utf8",
  );

  it("performs NO DML of its own — every write is a 0193 command", () => {
    expect(src).not.toMatch(/\.from\(/);
    expect(src).not.toMatch(/\.(insert|update|upsert|delete)\(/);
  });

  it("calls exactly the three 0193 commands and no other RPC", () => {
    const rpcNames = [...src.matchAll(/\.rpc\(\s*"([a-z_]+)"/g)].map((m) => m[1]).sort();
    expect(rpcNames).toEqual([
      "create_practitioner_waitlist_entry",
      "import_legacy_waitlist_entry",
      "set_waitlist_entry_availability",
    ]);
  });

  it("never reads a tenant or an actor from the form", () => {
    for (const forbidden of ['"studio_id"', '"p_studio_id"', '"actor_user_id"', '"user_id"']) {
      expect(src, `${forbidden} read from the form`).not.toContain(`formData, ${forbidden}`);
    }
  });
});

describe("the earliest real instant of a local date", () => {
  function isFirstInstantOf(iso: string | null, ymd: string, tz: string): boolean {
    if (iso === null) return false;
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return false;
    return (
      localDateString(new Date(t), tz) === ymd &&
      localDateString(new Date(t - 1), tz) !== ymd
    );
  }

  function firstInstant(ymd: string, tz: string): string | null {
    return studioLocalDateInstant(ymd, tz);
  }

  it("PARAMARIBO 1984-10-01 — the permanent regression case", () => {
    const tz = "America/Paramaribo";
    const iso = firstInstant("1984-10-01", tz);
    expect(iso).toBe("1984-10-01T03:30:00.000Z");
    expect(localDateString(new Date(Date.parse(iso!)), tz)).toBe("1984-10-01");
    expect(isFirstInstantOf(iso, "1984-10-01", tz)).toBe(true);
    expect(iso).not.toBe("1984-10-01T04:00:00.000Z");
  });

  it("FRACTIONAL and non-hour boundaries are exact, not rounded up", () => {
    for (const [tz, ymd, expected] of [
      ["America/Paramaribo", "1984-10-01", "1984-10-01T03:30:00.000Z"],
      ["Pacific/Rarotonga", "1984-10-28", "1984-10-28T10:00:00.000Z"],
      ["Pacific/Rarotonga", "1989-10-29", "1989-10-29T10:00:00.000Z"],
      ["Pacific/Kiritimati", "1979-10-01", "1979-10-01T10:40:00.000Z"],
    ] as const) {
      expect(firstInstant(ymd, tz), `${tz} ${ymd}`).toBe(expected);
      expect(isFirstInstantOf(expected, ymd, tz), `${tz} ${ymd} property`).toBe(true);
    }
  });

  it("REPEATED MIDNIGHT resolves to the EARLIER occurrence", () => {
    const tz = "Europe/Sofia";
    const iso = firstInstant("1979-10-01", tz);
    expect(iso).toBe("1979-09-30T21:00:00.000Z");
    expect(isFirstInstantOf(iso, "1979-10-01", tz)).toBe(true);
    expect(localTimeString(new Date("1979-09-30T22:00:00.000Z"), tz)).toBe("00:00");
    expect(localDateString(new Date("1979-09-30T22:00:00.000Z"), tz)).toBe("1979-10-01");
    expect(iso).not.toBe("1979-09-30T22:00:00.000Z");
  });

  it("ORDINARY MIDNIGHT resolves to midnight", () => {
    const iso = firstInstant("2025-03-04", "America/Toronto");
    expect(iso).toBe("2025-03-04T05:00:00.000Z");
    expect(localTimeString(new Date(Date.parse(iso!)), "America/Toronto")).toBe("00:00");
    expect(isFirstInstantOf(iso, "2025-03-04", "America/Toronto")).toBe(true);
    expect(localDateString(new Date("2025-03-04T00:00:00.000Z"), "America/Toronto")).toBe(
      "2025-03-03",
    );
  });

  it("SKIPPED MIDNIGHT resolves to the first representable instant", () => {
    for (const [tz, ymd, expected] of [
      ["America/Santiago", "2025-09-07", "2025-09-07T04:00:00.000Z"],
      ["America/Havana", "2025-03-09", "2025-03-09T05:00:00.000Z"],
    ] as const) {
      const iso = firstInstant(ymd, tz);
      expect(iso, `${tz} ${ymd}`).toBe(expected);
      expect(localTimeString(new Date(Date.parse(iso!)), tz), `${tz} ${ymd}`).toBe("01:00");
      expect(isFirstInstantOf(iso, ymd, tz), `${tz} ${ymd} property`).toBe(true);
    }
  });

  it("POSITIVE and NEGATIVE UTC offsets both hold the property", () => {
    for (const [tz, ymd] of [
      ["Australia/Sydney", "2025-03-04"],
      ["Pacific/Auckland", "2025-06-15"],
      ["Asia/Kolkata", "2025-03-04"],
      ["Asia/Kathmandu", "2025-03-04"],
      ["America/Toronto", "2025-07-04"],
      ["America/St_Johns", "2025-07-04"],
      ["Pacific/Marquesas", "2025-07-04"],
    ] as const) {
      expect(isFirstInstantOf(firstInstant(ymd, tz), ymd, tz), `${tz} ${ymd}`).toBe(true);
    }
    expect(firstInstant("2025-03-04", "Asia/Kolkata")).toBe("2025-03-03T18:30:00.000Z");
    expect(firstInstant("2025-03-04", "Asia/Kathmandu")).toBe("2025-03-03T18:15:00.000Z");
  });

  it("DST boundaries, forward and backward, hold the property", () => {
    for (const [tz, ymd] of [
      ["America/Toronto", "2026-03-08"],
      ["America/Toronto", "2025-11-02"],
      ["Australia/Sydney", "2025-10-05"],
      ["Australia/Sydney", "2025-04-06"],
      ["Pacific/Auckland", "2025-09-28"],
      ["Asia/Beirut", "2025-03-30"],
      ["Australia/Lord_Howe", "2025-10-05"],
      ["Australia/Lord_Howe", "2025-04-06"],
    ] as const) {
      expect(isFirstInstantOf(firstInstant(ymd, tz), ymd, tz), `${tz} ${ymd}`).toBe(true);
    }
  });

  it("HISTORICAL non-hour offsets hold the property", () => {
    for (const [tz, ymd] of [
      ["America/Toronto", "2009-05-14"],
      ["America/Toronto", "1996-01-02"],
      ["Australia/Sydney", "2001-09-11"],
      ["Europe/Lisbon", "1985-07-01"],
      ["Asia/Kolkata", "1974-11-30"],
      ["Europe/Amsterdam", "1970-05-01"],
      ["Asia/Singapore", "1981-12-31"],
      ["America/Paramaribo", "1975-06-01"],
    ] as const) {
      expect(isFirstInstantOf(firstInstant(ymd, tz), ymd, tz), `${tz} ${ymd}`).toBe(true);
    }
  });

  it("TODAY in a positive-offset zone is never pushed into the future", () => {
    for (const tz of ["Australia/Sydney", "Pacific/Auckland", "Asia/Kathmandu"]) {
      const today = localDateString(new Date(), tz);
      const iso = firstInstant(today, tz);
      expect(isFirstInstantOf(iso, today, tz), `${tz} today`).toBe(true);
      expect(Date.parse(iso!)).toBeLessThanOrEqual(Date.now());
    }
  });

  it("A SKIPPED LOCAL DATE is refused — there is no first instant to return", () => {
    expect(firstInstant("2011-12-30", "Pacific/Apia")).toBeNull();
    expect(firstInstant("1994-12-31", "Pacific/Kiritimati")).toBeNull();
  });

  it("an INVALID or ABSENT timezone is refused, never read as UTC", () => {
    for (const tz of ["Not/AZone", "", "UTC+5", "America/Atlantis"]) {
      expect(firstInstant("2025-03-04", tz), tz).toBeNull();
    }
    expect(studioLocalDateInstant("2025-03-04", null)).toBeNull();
  });

  it("an impossible calendar date is refused", () => {
    for (const ymd of ["2025-02-30", "2025-13-01", "2025-00-10", "2025-04-31"]) {
      expect(firstInstant(ymd, "America/Toronto"), ymd).toBeNull();
    }
  });

  it("a malformed date string is refused before any conversion", () => {
    for (const ymd of ["04/03/2025", "2025-3-4", "yesterday", "", "2025-03-04T00:00:00Z"]) {
      expect(firstInstant(ymd, "America/Toronto"), ymd).toBeNull();
    }
  });

  it("SWEEP — the property holds across every zone the platform knows", () => {
    const zones: string[] =
      typeof (Intl as unknown as { supportedValuesOf?: (k: string) => string[] })
        .supportedValuesOf === "function"
        ? (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf(
            "timeZone",
          )
        : ["America/Toronto", "Australia/Sydney", "America/Paramaribo"];
    expect(zones.length).toBeGreaterThan(50);

    const HARD_ZONES = [
      "America/Paramaribo",
      "Pacific/Kiritimati",
      "Pacific/Rarotonga",
      "Europe/Sofia",
      "America/Santiago",
      "America/Havana",
      "Australia/Lord_Howe",
      "Pacific/Apia",
    ];
    const sampled = Array.from(
      new Set([...zones.filter((_, i) => i % 4 === 0), ...HARD_ZONES.filter((z) => zones.includes(z))]),
    );
    expect(sampled.length).toBeGreaterThan(40);
    for (const hard of HARD_ZONES) {
      if (zones.includes(hard)) expect(sampled, `${hard} was sampled out`).toContain(hard);
    }

    const failures: string[] = [];
    for (const tz of sampled) {
      for (const ymd of ["1979-10-01", "1984-10-01", "1984-10-28", "2025-03-09"]) {
        const iso = firstInstant(ymd, tz);
        if (iso === null) {
          const base = Date.parse(`${ymd}T00:00:00.000Z`);
          let exists = false;
          for (let h = -14; h <= 14 && !exists; h += 1) {
            if (localDateString(new Date(base + h * 3_600_000), tz) === ymd) exists = true;
          }
          if (exists) failures.push(`false refusal: ${tz} ${ymd}`);
          continue;
        }
        if (!isFirstInstantOf(iso, ymd, tz)) failures.push(`not first instant: ${tz} ${ymd} ${iso}`);
      }
    }
    expect(failures).toEqual([]);
    // EXPLICIT BUDGET, well above the measured ~2.5s so a slow runner does not
    // turn breadth into a red.
  }, 30_000);

  it("the ACTION refuses rather than importing when the studio has no timezone", async () => {
    arrangeActor("owner", ACTOR, null);
    arrangeRpc({ data: rows("imported") });
    const res = await importLegacyWaitlistEntryAction(
      form({
        name: "Ada",
        email: "ada@example.com",
        provenance: "operator_supplied",
        joined_at: "2025-03-04",
      }),
    );
    expect(res.ok).toBe(false);
    expect(calls).toEqual([]);
    expect(errors.join("\n")).toContain("unresolvable_local_date");
  });

  it("the ACTION sends the first instant end to end", async () => {
    arrangeActor("owner", ACTOR, "Australia/Sydney");
    arrangeRpc({ data: rows("imported") });
    await importLegacyWaitlistEntryAction(
      form({
        name: "Ada",
        email: "ada@example.com",
        provenance: "operator_supplied",
        joined_at: "2024-12-25",
      }),
    );
    const sent = String(calls[0].args.p_joined_at);
    expect(isFirstInstantOf(sent, "2024-12-25", "Australia/Sydney")).toBe(true);
  });

  it("still sends NO date under unknown provenance, whatever the timezone", async () => {
    arrangeActor("owner", ACTOR, "Australia/Sydney");
    arrangeRpc({ data: rows("imported") });
    await importLegacyWaitlistEntryAction(
      form({ name: "Ada", email: "ada@example.com", provenance: "unknown", joined_at: "2024-12-25" }),
    );
    expect(calls[0].args.p_joined_at).toBeNull();
  });

  it("SOURCE CONTRACT — a boundary search, not a wall-clock grid", () => {
    const src = readFileSync(join(process.cwd(), "lib/waitlist/studio-local-date.ts"), "utf8");
    expect(src).toContain("@/lib/booking/tz");
    expect(src).toContain("tzOffsetMinutes");
    expect(src).toContain("localDateString");
    expect(src).not.toMatch(/new Date\(\s*(typed|ymd|joinedAt|localDate)\s*\)/);
    expect(src).not.toMatch(/from "(date-fns|luxon|dayjs|moment|@js-joda)/);
    const action = readFileSync(
      join(process.cwd(), "app/(app)/settings/waitlist/profile-actions.ts"),
      "utf8",
    );
    expect(action).not.toContain("tzOffsetMinutes");
    expect(action).not.toMatch(/new Date\([^)]+\)/);
  });
});
