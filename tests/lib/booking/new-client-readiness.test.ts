import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({})) }));
vi.mock("@/lib/booking/queries", () => ({
  getActiveServices: vi.fn(),
}));
vi.mock("@/lib/booking/studio-wide-availability", () => ({
  getStudioWideDefaultsSafe: vi.fn(),
}));
vi.mock("@/lib/booking/new-client-admission", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getNewClientAdmissionMode: vi.fn(async () => ({ ok: true, mode: "open", source: "persisted" })),
}));
vi.mock("@/lib/consent/launch-readiness", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getTreatmentConsentReadiness: vi.fn(),
}));
const {
  computeNewClientReadiness,
  getNewClientReadiness,
  isOpenDay,
  windowFitsDuration,
  NEW_CLIENT_BLOCKER_KEYS,
  NEW_CLIENT_BLOCKER_AUTHORITIES,
  NEW_CLIENT_BLOCKER_PREREQUISITES,
} = await import("@/lib/booking/new-client-readiness");
const queries = await import("@/lib/booking/queries");
const wideAvailability = await import("@/lib/booking/studio-wide-availability");
const consent = await import("@/lib/consent/launch-readiness");
const STUDIO = {
  name: "Willow",
  slug: "willow",
  timezone: "America/Toronto",
  default_appointment_duration_minutes: 60,
  buffer_minutes: 15,
  public_booking_horizon_months: 3 as const,
};
const svc = (over: Record<string, unknown> = {}) =>
  ({
    id: "s1",
    name: "New Client Consultation",
    modality: "consultation",
    active: true,
    default_duration_minutes: 60,
    ...over,
  }) as never;
const CONSULTATION = svc();
const win = (open: string, close: string) => ({
  is_open: true,
  open_time: open,
  close_time: close,
});
const OPEN_DAY = win("09:00:00", "17:00:00");
const CLOSED_DAY = { is_open: false, open_time: null, close_time: null };
const admission = (mode: "open" | "waitlist" | "closed") => ({
  ok: true as const,
  mode,
  source: "persisted" as const,
});
const WAITLIST = admission("waitlist");
const CLOSED = admission("closed");
const ADMISSION_UNKNOWN = { ok: false as const };
const ALL_GOOD = {
  studio: STUDIO,
  services: { ok: true as const, services: [CONSULTATION] },
  availability: { ok: true as const, days: [OPEN_DAY] },
  treatmentConsent: { ok: true as const, ready: true },
  admission: admission("open"),
};
type Input = Parameters<typeof computeNewClientReadiness>[0];
const compute = (over: Partial<Input> = {}) =>
  computeNewClientReadiness({ ...ALL_GOOD, ...over });
function notReady(over: Partial<Input>) {
  const r = compute(over);
  if (r.status !== "not_ready") throw new Error(`expected not_ready, got ${r.status}`);
  return { ...r, keys: r.blockers.map((b) => b.key) };
}
const strip = (src: string) =>
  src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
const LAUNCH = "app/(app)/settings/launch/page.tsx";
const AUTHORITY = "lib/booking/new-client-readiness.ts";
const source = (path: string) => strip(readFileSync(path, "utf8"));
describe("computeNewClientReadiness — the three states", () => {
  it("READY only when every authority answered and every requirement is met", () => {
    expect(compute()).toEqual({ status: "ready" });
  });
  it("NOT_READY states the missing fact, and points at the first one in canonical order", () => {
    const r = notReady({
      services: { ok: true, services: [] },
      availability: { ok: true, days: [] },
    });
    expect(r.keys).toEqual([
      "consultation_service",
      "availability",
    ]);
    expect(r.nextStep?.key).toBe("consultation_service");
    expect(r.blockers[0].label).toMatch(/consultation service/i);
    expect(r.unavailable).toEqual([]);
  });
});
describe("UNKNOWN MUST NOT COLLAPSE TO NOT_READY", () => {
  it.each([
    ["services", { services: { ok: false as const } }],
    ["availability", { availability: { ok: false as const } }],
    ["treatment_consent", { treatmentConsent: { ok: false as const } }],
  ])("a failed %s read is UNKNOWN, never NOT_READY", (key, override) => {
    expect(compute(override)).toEqual({ status: "unknown", unavailable: [key] });
  });
  it("every authority down at once is still UNKNOWN, and names all three", () => {
    const r = compute({
      services: { ok: false },
      availability: { ok: false },
      treatmentConsent: { ok: false },
    });
    expect(r).toEqual({
      status: "unknown",
      unavailable: ["services", "availability", "treatment_consent"],
    });
  });
});
describe("a proven blocker still answers, but never claims to be exhaustive", () => {
  it("NOT_READY survives an unavailable authority and carries what it could not read", () => {
    const r = notReady({
      availability: { ok: true, days: [CLOSED_DAY] },
      treatmentConsent: { ok: false },
    });
    expect(r.keys).toEqual(["availability"]);
    expect(r.unavailable).toEqual(["treatment_consent"]);
  });
  it("an open PRACTITIONER row cannot rescue a closed studio-wide week", () => {
    expect(notReady({ availability: { ok: true, days: [CLOSED_DAY] } }).keys).toContain("availability");
  });
});
describe("composition — the SAME predicates the booking path enforces", () => {
  it.each([
    ["accepts a name-fallback consultation, as isBookableByNewClient does", svc({ modality: null }), { status: "ready" }],
    ["an INACTIVE consultation is not bookable, so it is not readiness", svc({ name: "Consultation", active: false }), expect.objectContaining({ status: "not_ready" })],
    [
      "an ordinary active treatment is NOT a new-client path",
      svc({ name: "Upper Lip", modality: "electrolysis" }),
      expect.objectContaining({ status: "not_ready", blockers: [expect.objectContaining({ key: "consultation_service" })] }),
    ],
  ])("%s", (_label, service, expected) => {
    expect(compute({ services: { ok: true, services: [service] } })).toEqual(expected);
  });
  it("isOpenDay requires both ends, not just the flag", () => {
    expect(isOpenDay(OPEN_DAY)).toBe(true);
    expect(isOpenDay({ is_open: true, open_time: "09:00:00", close_time: null })).toBe(false);
    expect(isOpenDay({ is_open: false, open_time: "09:00:00", close_time: "17:00:00" })).toBe(false);
  });
});
describe("studio-row requirements", () => {
  it.each([
    ["studio_name", { name: "  " }],
    ["booking_link", { slug: "" }],
    ["booking_settings", { timezone: "" }],
    ["booking_settings", { timezone: "Not/AZone" }],
    ["booking_settings", { buffer_minutes: null as never }],
  ])("%s is proven from the loaded row (%j)", (key, override) => {
    expect(notReady({ studio: { ...STUDIO, ...override } }).keys).toContain(key);
  });
});
describe("getNewClientReadiness — a throwing query becomes UNKNOWN, not zero", () => {
  beforeEach(() => vi.clearAllMocks());
  const boom = new Error("boom");
  function answer(services: unknown, days: unknown, ready = true) {
    if (services instanceof Error) vi.mocked(queries.getActiveServices).mockRejectedValue(services);
    else vi.mocked(queries.getActiveServices).mockResolvedValue(services as never);
    if (days instanceof Error) vi.mocked(wideAvailability.getStudioWideDefaultsSafe).mockRejectedValue(days);
    else vi.mocked(wideAvailability.getStudioWideDefaultsSafe).mockResolvedValue(days as never);
    vi.mocked(consent.getTreatmentConsentReadiness).mockResolvedValue({ ok: true, ready });
  }
  const load = () => getNewClientReadiness({ id: "st", ...STUDIO });
  it.each([
    ["getActiveServices throwing", "services", () => answer(boom, [OPEN_DAY])],
    ["a failed studio-wide read", "availability", () => answer([CONSULTATION], boom)],
  ])("%s is UNKNOWN (%s), never a proven zero", async (_label, key, arrange) => {
    arrange();
    expect(await load()).toEqual({ status: "unknown", unavailable: [key] });
  });
  it("one failed authority does not take out the others", async () => {
    answer([CONSULTATION], boom, false);
    const r = await load();
    expect(r.status).toBe("not_ready");
    if (r.status !== "not_ready") throw new Error("unreachable");
    expect(r.blockers.map((b) => b.key)).toEqual(["treatment_consent"]);
    expect(r.unavailable).toEqual(["availability"]);
  });
  it("all three answering and satisfied is READY, read from THIS studio's studio-wide defaults", async () => {
    answer([CONSULTATION], [OPEN_DAY]);
    expect((await load()).status).toBe("ready");
    expect(
      vi.mocked(wideAvailability.getStudioWideDefaultsSafe),
      "readiness must read studio-wide availability",
    ).toHaveBeenCalled();
    expect(
      vi.mocked(wideAvailability.getStudioWideDefaultsSafe).mock.calls[0]?.[1],
      "scoped to this studio",
    ).toBe("st");
  });
  it("a studio whose studio-wide days are all closed is NOT ready", async () => {
    answer([CONSULTATION], [CLOSED_DAY]);
    expect((await load()).status).toBe("not_ready");
  });
});
describe("no surface re-derives 'consultation' for itself", () => {
  it("no owner-facing readiness surface compares modality to a raw string", () => {
    for (const path of [LAUNCH, AUTHORITY]) {
      expect(source(path), `${path} must ask isBookableByNewClient`).not.toMatch(
        /modality\s*===\s*["']consultation["']/,
      );
    }
  });
  it("the canonical authority asks the canonical predicate, and the studio-wide scope, not every row", () => {
    const code = source(AUTHORITY);
    expect(code).toContain("isBookableByNewClient");
    expect(code).toContain("getStudioWideDefaultsSafe");
    expect(code).not.toContain("getAvailabilityDefaults");
  });
  it("the strip helper itself is not vacuous", () => {
    expect(strip('// modality === "consultation"')).not.toContain("modality");
    expect(strip('/* modality === "consultation" */')).not.toContain("modality");
    expect(strip('// note\nmodality === "consultation"')).toContain("modality");
  });
});
describe("ONB-02 / NEW-CLIENT-MODE-01: admission is evidence, and UNKNOWN never reopens", () => {
  it("a WAIT studio with every prerequisite satisfied is NOT ordinary-ready, and reports admission, never a misconfiguration", () => {
    const r = notReady({ admission: WAITLIST });
    expect(r.keys).toContain("wait_admission");
    const wait = r.blockers.find((b) => b.key === "wait_admission");
    expect(wait?.label).toMatch(/waitlist/i);
    expect(wait?.label).not.toMatch(/not set|missing|incomplete|invalid/i);
  });
  it("WAITLIST keeps the structural items, and is the LAST step offered behind them", () => {
    const r = notReady({
      admission: WAITLIST,
      services: { ok: true, services: [] },
    });
    expect(r.keys).toContain("wait_admission");
    expect(r.keys).toContain("consultation_service");
    expect(r.nextStep?.key).toBe("consultation_service");
  });
  it("a WAIT pause is a PROVEN blocker, so it legitimately outranks unknown", () => {
    const r = notReady({
      admission: WAITLIST,
      treatmentConsent: { ok: false },
    });
    expect(r.unavailable).toContain("treatment_consent");
  });
  it("CLOSED is a deliberate state, NOT a pile of setup failures", () => {
    const r = notReady({
      admission: CLOSED,
      services: { ok: true, services: [] },
      availability: { ok: true, days: [] },
    });
    expect(r.keys).toContain("admission_closed");
    expect(r.keys, "closure must not read as misconfiguration").not.toContain(
      "consultation_service",
    );
    expect(r.keys).not.toContain("availability");
    expect(r.keys).not.toContain("bookable_window");
    const closed = r.blockers.find((b) => b.key === "admission_closed");
    expect(closed?.label).not.toMatch(/not set|missing|incomplete|invalid/i);
  });
  it("UNKNOWN admission is never ready, never silently OPEN, and does not masquerade as CLOSED", () => {
    const r = compute({ admission: ADMISSION_UNKNOWN });
    expect(r.status).toBe("unknown");
    if (r.status !== "unknown") throw new Error("expected unknown");
    expect(r.unavailable).toContain("admission");
    expect(JSON.stringify(r)).not.toMatch(/admission_closed/);
  });
});
describe("ONB-02 P1: the owner launch surface CONSUMES the canonical authority", () => {
  const code = source(LAUNCH);
  it("EVERY key the authority owns is rendered — exhaustive, not a hand list", () => {
    expect(NEW_CLIENT_BLOCKER_KEYS.length).toBeGreaterThanOrEqual(7);
    for (const key of NEW_CLIENT_BLOCKER_KEYS) {
      expect(
        code.includes(`status: owned("${key}")`) ||
          code.includes(`status: chosen("${key}")`),
        `${key} is owned by the authority but no row takes its STATUS from it`,
      ).toBe(true);
    }
    expect(code).not.toMatch(/owned\(\s*"[a-z_]+"\s*,/);
    expect(code).toContain("NEW_CLIENT_BLOCKER_AUTHORITIES[key]");
  });
  it("the page renders UNKNOWN as its own state, and an unreadable admission mode never as a missing setup step or a green row", () => {
    expect(code).toMatch(
      /authorities\.some\(\(a\) => unavailableAuthorities\.has\(a\)\)\s*\)\s*return "unknown";/,
    );
    expect(code).toMatch(
      /provenBlockers\.has\(key\)\s*\?\s*"needs_setup"\s*:\s*"ready"/,
    );
    expect(code).not.toMatch(
      /status: provenBlockers\.has\("(?:wait_admission|admission_closed)"\)/,
    );
    for (const key of ["wait_admission", "admission_closed"] as const) {
      expect(code).toContain(`status: chosen("${key}")`);
    }
    expect(code).toMatch(/const chosen[\s\S]{0,400}?owned\(key\)/);
    expect(code).toMatch(/status === "needs_setup" \? "manual" : status/);
    const unknownBranches = code.match(/unavailableAuthorities\.has\("admission"\)/g);
    expect(unknownBranches?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
  it("every key declares the authorities its truth actually depends on", () => {
    for (const key of NEW_CLIENT_BLOCKER_KEYS) {
      expect(
        NEW_CLIENT_BLOCKER_AUTHORITIES[key],
        `${key} must declare its dependencies`,
      ).toBeDefined();
    }
    expect(NEW_CLIENT_BLOCKER_AUTHORITIES).toMatchObject({
      bookable_window: ["services", "availability"],
      consultation_service: ["services"],
      treatment_consent: ["treatment_consent"],
      wait_admission: ["admission"],
      admission_closed: ["admission"],
    });
  });
  it("a row's copy claims ONLY what its own key proves", () => {
    const row = code.slice(
      code.indexOf('title: "Studio profile"'),
      code.indexOf('title: "Public booking link"'),
    );
    expect(row.length).toBeGreaterThan(0);
    expect(row, "studio_name copy must not claim the slug").not.toMatch(/slug/i);
    expect(code).toContain('owned("booking_link")');
  });
  it("the launch page CALLS the canonical loader, and re-derives NONE of the facts the authority owns", () => {
    expect(code).toMatch(/await\s+getNewClientReadiness\s*\(/);
    for (const bypass of [
      "getActiveServices",
      "getAvailabilityDefaults",
      "getTreatmentConsentReadiness",
      "isBookableByNewClient",
    ]) {
      expect(code, `${LAUNCH} must not re-derive via ${bypass}`).not.toContain(
        bypass,
      );
    }
  });
  it("the admission row's ready-state copy does not assert that booking works", () => {
    const row = code.slice(
      code.indexOf('title: "New client admission"'),
      code.indexOf('title: "Client confirmation emails"'),
    );
    expect(row.length).toBeGreaterThan(0);
    expect(row, "must not promise direct booking").not.toMatch(
      /can book directly/i,
    );
    expect(row).toMatch(/Waitlist admission is off/i);
  });
});
describe("ONB-02 P2: an open window must actually FIT a bookable consultation", () => {
  it("1. a 30-minute window and a 60-minute consultation is NOT ready", () => {
    const { keys } = notReady({
      services: { ok: true, services: [svc()] },
      availability: { ok: true, days: [win("09:00:00", "09:30:00")] },
    });
    expect(keys).toContain("bookable_window");
    expect(keys).not.toContain("availability");
    expect(keys).not.toContain("consultation_service");
  });
  it.each([
    ["2. a 60-minute window and a 60-minute consultation satisfies availability", [svc()], [win("09:00:00", "10:00:00")]],
    [
      "3. ANY valid pairing across several services and windows is enough",
      [svc({ id: "long", default_duration_minutes: 90 }), svc({ id: "short", default_duration_minutes: 30 })],
      [win("09:00:00", "09:30:00"), win("13:00:00", "13:20:00")],
    ],
  ])("%s", (_label, services, days) => {
    expect(compute({ services: { ok: true, services }, availability: { ok: true, days } }).status).toBe("ready");
  });
  it("the pairing is UNKNOWN when EITHER authority could not answer", () => {
    for (const override of [
      { services: { ok: false as const } },
      { availability: { ok: false as const } },
    ]) {
      const r = compute({
        services: { ok: true, services: [svc()] },
        availability: { ok: true, days: [win("09:00:00", "09:30:00")] },
        ...override,
      });
      if (r.status === "not_ready") {
        expect(r.blockers.map((b) => b.key)).not.toContain("bookable_window");
      } else {
        expect(r.status).toBe("unknown");
      }
    }
  });
  it("the boundary is the SERVICE end against close, with no buffer subtracted", () => {
    expect(windowFitsDuration(win("09:00:00", "10:00:00"), 60)).toBe(true);
    expect(windowFitsDuration(win("09:00:00", "09:59:00"), 60)).toBe(false);
    expect(windowFitsDuration(win("09:00", "10:00"), 60)).toBe(true);
    expect(windowFitsDuration({ is_open: false, open_time: "09:00:00", close_time: "18:00:00" }, 60)).toBe(false);
    expect(windowFitsDuration(win("bogus", "10:00:00"), 60)).toBe(false);
    expect(windowFitsDuration(win("25:00:00", "26:00:00"), 60)).toBe(false);
    expect(windowFitsDuration(win("09:00:00", "10:00:00"), 0)).toBe(false);
  });
});
describe("ONB-02: a conditional fact is never READY on an unproven pairing", () => {
  const code = source(LAUNCH);
  it("the authority DECLARES the pairing's prerequisites", () => {
    expect(NEW_CLIENT_BLOCKER_PREREQUISITES.bookable_window).toEqual([
      "consultation_service",
      "availability",
    ]);
    for (const key of NEW_CLIENT_BLOCKER_KEYS) {
      expect(
        NEW_CLIENT_BLOCKER_PREREQUISITES[key],
        `${key} must declare its prerequisites`,
      ).toBeDefined();
      if (key !== "bookable_window") {
        expect(NEW_CLIENT_BLOCKER_PREREQUISITES[key]).toEqual([]);
      }
    }
  });
  it("the compute really does omit the pairing when a half is missing", () => {
    const noConsult = notReady({ services: { ok: true, services: [] } }).keys;
    expect(noConsult).toContain("consultation_service");
    expect(noConsult).not.toContain("bookable_window");
    const noDay = notReady({ availability: { ok: true, days: [] } }).keys;
    expect(noDay).toContain("availability");
    expect(noDay).not.toContain("bookable_window");
  });
  it("the page maps a blocked prerequisite to not_applicable, never ready, and counts it as neither done nor to do", () => {
    expect(code).toContain("NEW_CLIENT_BLOCKER_PREREQUISITES[key]");
    expect(code).toMatch(
      /NEW_CLIENT_BLOCKER_PREREQUISITES\[key\]\.some\(\(pre\) => provenBlockers\.has\(pre\)\)[\s\S]{0,60}return "not_applicable";/,
    );
    expect(code.indexOf('return "not_applicable"')).toBeLessThan(
      code.indexOf('provenBlockers.has(key) ? "needs_setup" : "ready"'),
    );
    expect(code).toContain('rows.filter((r) => r.status === "ready").length');
    expect(code).toContain('rows.filter((r) => r.status === "needs_setup").length');
    expect(code).toContain('case "not_applicable":');
  });
});
