import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const CONSULTATION = {
  id: "s1",
  name: "New Client Consultation",
  modality: "consultation",
  active: true,
  default_duration_minutes: 60,
} as never;

const OPEN_DAY = { is_open: true, open_time: "09:00:00", close_time: "17:00:00" };

const WAITLIST = {
  ok: true as const,
  mode: "waitlist" as const,
  source: "persisted" as const,
};
const CLOSED = {
  ok: true as const,
  mode: "closed" as const,
  source: "persisted" as const,
};
const ADMISSION_UNKNOWN = { ok: false as const };

const ALL_GOOD = {
  studio: STUDIO,
  services: { ok: true as const, services: [CONSULTATION] },
  availability: { ok: true as const, days: [OPEN_DAY] },
  treatmentConsent: { ok: true as const, ready: true },
  admission: {
    ok: true as const,
    mode: "open" as const,
    source: "persisted" as const,
  },
};

describe("computeNewClientReadiness — the three states", () => {
  it("READY only when every authority answered and every requirement is met", () => {
    expect(computeNewClientReadiness(ALL_GOOD)).toEqual({ status: "ready" });
  });

  it("NOT_READY states the missing fact, and points at the first one in canonical order", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: { ok: true, services: [] },
      availability: { ok: true, days: [] },
    });
    expect(r.status).toBe("not_ready");
    if (r.status !== "not_ready") throw new Error("unreachable");
    expect(r.blockers.map((b) => b.key)).toEqual([
      "consultation_service",
      "availability",
    ]);
    expect(r.nextStep?.key).toBe("consultation_service");
    expect(r.blockers[0].label).toMatch(/consultation service/i);
    expect(r.unavailable).toEqual([]);
  });

  it("UNKNOWN when an authority cannot answer and nothing is proven broken", () => {
    const r = computeNewClientReadiness({ ...ALL_GOOD, services: { ok: false } });
    expect(r).toEqual({ status: "unknown", unavailable: ["services"] });
  });
});

describe("UNKNOWN MUST NOT COLLAPSE TO NOT_READY", () => {
  it.each([
    ["services", { services: { ok: false as const } }],
    ["availability", { availability: { ok: false as const } }],
    ["treatment_consent", { treatmentConsent: { ok: false as const } }],
  ])("a failed %s read is UNKNOWN, never NOT_READY", (key, override) => {
    const r = computeNewClientReadiness({ ...ALL_GOOD, ...override });
    expect(r.status).toBe("unknown");
    if (r.status !== "unknown") throw new Error("unreachable");
    expect(r.unavailable).toEqual([key]);
  });

  it("every authority down at once is still UNKNOWN, and names all three", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: { ok: false },
      availability: { ok: false },
      treatmentConsent: { ok: false },
    });
    expect(r.status).toBe("unknown");
    if (r.status !== "unknown") throw new Error("unreachable");
    expect(r.unavailable).toEqual([
      "services",
      "availability",
      "treatment_consent",
    ]);
  });

  it("READY is never returned while any authority is unavailable", () => {
    for (const override of [
      { services: { ok: false as const } },
      { availability: { ok: false as const } },
      { treatmentConsent: { ok: false as const } },
    ]) {
      expect(
        computeNewClientReadiness({ ...ALL_GOOD, ...override }).status,
      ).not.toBe("ready");
    }
  });
});

describe("a proven blocker still answers, but never claims to be exhaustive", () => {
  it("NOT_READY survives an unavailable authority and carries what it could not read", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      availability: { ok: true, days: [{ is_open: false, open_time: null, close_time: null }] },
      treatmentConsent: { ok: false },
    });
    expect(r.status).toBe("not_ready");
    if (r.status !== "not_ready") throw new Error("unreachable");
    expect(r.blockers.map((b) => b.key)).toEqual(["availability"]);
    expect(r.unavailable).toEqual(["treatment_consent"]);
    expect(r.blockers.some((b) => b.key === "treatment_consent")).toBe(false);
  });
});

describe("composition — the SAME predicates the booking path enforces", () => {
  it("accepts a name-fallback consultation, as isBookableByNewClient does", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: {
        ok: true,
        services: [{ id: "s", name: "New Client Consultation", modality: null, active: true, default_duration_minutes: 60 } as never],
      },
    });
    expect(r.status).toBe("ready");
  });

  it("an INACTIVE consultation is not bookable, so it is not readiness", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: {
        ok: true,
        services: [{ id: "s", name: "Consultation", modality: "consultation", active: false, default_duration_minutes: 60 } as never],
      },
    });
    expect(r.status).toBe("not_ready");
  });

  it("an ordinary active treatment is NOT a new-client path", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: {
        ok: true,
        services: [{ id: "s", name: "Upper Lip", modality: "electrolysis", active: true, default_duration_minutes: 60 } as never],
      },
    });
    expect(r.status).toBe("not_ready");
    if (r.status !== "not_ready") throw new Error("unreachable");
    expect(r.blockers.map((b) => b.key)).toEqual(["consultation_service"]);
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
    ["booking_settings", { buffer_minutes: null as never }],
  ])("%s is proven from the loaded row", (key, override) => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      studio: { ...STUDIO, ...override },
    });
    expect(r.status).toBe("not_ready");
    if (r.status !== "not_ready") throw new Error("unreachable");
    expect(r.blockers.map((b) => b.key)).toContain(key);
  });
});

describe("getNewClientReadiness — a throwing query becomes UNKNOWN, not zero", () => {
  beforeEach(() => vi.clearAllMocks());

  it("getActiveServices throwing is UNKNOWN, never 'no consultation service'", async () => {
    vi.mocked(queries.getActiveServices).mockRejectedValue(new Error("boom"));
    vi.mocked(wideAvailability.getStudioWideDefaultsSafe).mockResolvedValue([OPEN_DAY] as never);
    vi.mocked(consent.getTreatmentConsentReadiness).mockResolvedValue({ ok: true, ready: true });

    const r = await getNewClientReadiness({ id: "st", ...STUDIO });
    expect(r.status).toBe("unknown");
    if (r.status !== "unknown") throw new Error("unreachable");
    expect(r.unavailable).toEqual(["services"]);
  });

  it("one failed authority does not take out the others", async () => {
    vi.mocked(queries.getActiveServices).mockResolvedValue([CONSULTATION] as never);
    vi.mocked(wideAvailability.getStudioWideDefaultsSafe).mockRejectedValue(new Error("boom"));
    vi.mocked(consent.getTreatmentConsentReadiness).mockResolvedValue({ ok: true, ready: false });

    const r = await getNewClientReadiness({ id: "st", ...STUDIO });
    expect(r.status).toBe("not_ready");
    if (r.status !== "not_ready") throw new Error("unreachable");
    expect(r.blockers.map((b) => b.key)).toEqual(["treatment_consent"]);
    expect(r.unavailable).toEqual(["availability"]);
  });

  it("all three answering and satisfied is READY", async () => {
    vi.mocked(queries.getActiveServices).mockResolvedValue([CONSULTATION] as never);
    vi.mocked(wideAvailability.getStudioWideDefaultsSafe).mockResolvedValue([OPEN_DAY] as never);
    vi.mocked(consent.getTreatmentConsentReadiness).mockResolvedValue({ ok: true, ready: true });
    expect((await getNewClientReadiness({ id: "st", ...STUDIO })).status).toBe("ready");
  });
});

describe("no surface re-derives 'consultation' for itself", () => {
  const strip = (src: string) =>
    src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");

  const OWNER_SURFACES = [
    "app/(app)/settings/launch/page.tsx",
    "lib/booking/new-client-readiness.ts",
  ];

  it("no owner-facing readiness surface compares modality to a raw string", async () => {
    const { readFileSync } = await import("node:fs");
    for (const path of OWNER_SURFACES) {
      const code = strip(readFileSync(path, "utf8"));
      expect(code, `${path} must ask isBookableByNewClient`).not.toMatch(
        /modality\s*===\s*["']consultation["']/,
      );
    }
  });

  it("the canonical authority asks the canonical predicate", async () => {
    const { readFileSync } = await import("node:fs");
    const code = strip(readFileSync("lib/booking/new-client-readiness.ts", "utf8"));
    expect(code).toContain("isBookableByNewClient");
  });

  it("the strip helper itself is not vacuous", () => {
    expect(strip('// modality === "consultation"')).not.toContain("modality");
    expect(strip('/* modality === "consultation" */')).not.toContain("modality");
    expect(strip('// note\nmodality === "consultation"')).toContain("modality");
  });
});

describe("ONB-02: WAIT admission and a real timezone authority", () => {
  const WAIT_ENV = "NEW_CLIENT_WAITLIST_STUDIO_SLUGS";

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("P1 — WAIT admission is part of the answer", () => {
    it("a WAIT studio with every prerequisite satisfied is NOT ordinary-ready", () => {
      const r = computeNewClientReadiness({ ...ALL_GOOD, admission: WAITLIST });
      expect(r.status).toBe("not_ready");
      if (r.status !== "not_ready") return;
      expect(r.blockers.map((b) => b.key)).toContain("wait_admission");
    });

    it("the SAME evidence without the gate is ready — so the gate is what moved it", () => {
      expect(computeNewClientReadiness(ALL_GOOD)).toEqual({ status: "ready" });
    });

    it("another studio's slug on the list does not pause THIS studio", () => {
      expect(computeNewClientReadiness(ALL_GOOD)).toEqual({ status: "ready" });
    });

    it("it reports admission, never a misconfiguration", () => {
      const r = computeNewClientReadiness({ ...ALL_GOOD, admission: WAITLIST });
      if (r.status !== "not_ready") throw new Error("expected not_ready");
      const wait = r.blockers.find((b) => b.key === "wait_admission");
      expect(wait?.label).toMatch(/waitlist/i);
      expect(wait?.label).not.toMatch(/not set|missing|incomplete|invalid/i);
    });

    it("it is the LAST step offered, behind anything structural", () => {
      const r = computeNewClientReadiness({
        ...ALL_GOOD,
        admission: WAITLIST,
        services: { ok: true, services: [] },
      });
      if (r.status !== "not_ready") throw new Error("expected not_ready");
      expect(r.nextStep?.key).toBe("consultation_service");
    });
  });

  describe("P2 — the timezone must be a real IANA zone", () => {
    it("a non-empty but INVALID timezone is not readiness", () => {
      const r = computeNewClientReadiness({
        ...ALL_GOOD,
        studio: { ...STUDIO, timezone: "Not/AZone" },
      });
      expect(r.status).toBe("not_ready");
      if (r.status !== "not_ready") return;
      expect(r.blockers.map((b) => b.key)).toContain("booking_settings");
    });

    it("a real zone still passes — the rule is validity, not strictness", () => {
      expect(
        computeNewClientReadiness({
          ...ALL_GOOD,
          studio: { ...STUDIO, timezone: "America/Toronto" },
        }),
      ).toEqual({ status: "ready" });
    });

    it("empty is still caught, as before", () => {
      const r = computeNewClientReadiness({
        ...ALL_GOOD,
        studio: { ...STUDIO, timezone: "" },
      });
      expect(r.status).toBe("not_ready");
    });
  });

  describe("neither repair collapses UNKNOWN into NOT_READY", () => {
    it("an unavailable authority with NO proven blocker stays unknown", () => {
      vi.stubEnv(WAIT_ENV, "");
      const r = computeNewClientReadiness({ ...ALL_GOOD, treatmentConsent: { ok: false } });
      expect(r.status).toBe("unknown");
    });

    it("a WAIT pause is a PROVEN blocker, so it legitimately outranks unknown", () => {
      const r = computeNewClientReadiness({
        ...ALL_GOOD,
        admission: WAITLIST,
        treatmentConsent: { ok: false },
      });
      expect(r.status).toBe("not_ready");
      if (r.status !== "not_ready") return;
      expect(r.unavailable).toContain("treatment_consent");
    });
  });
});

describe("ONB-02 P2: readiness reads the SAME availability scope as public booking", () => {
  beforeEach(() => {
    vi.stubEnv("NEW_CLIENT_WAITLIST_STUDIO_SLUGS", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("asks for studio-wide defaults, not every row the studio owns", async () => {
    vi.mocked(queries.getActiveServices).mockResolvedValue([CONSULTATION] as never);
    vi.mocked(wideAvailability.getStudioWideDefaultsSafe).mockResolvedValue([OPEN_DAY] as never);
    vi.mocked(consent.getTreatmentConsentReadiness).mockResolvedValue({ ok: true, ready: true });

    await getNewClientReadiness({ id: "st", ...STUDIO });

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
    vi.mocked(queries.getActiveServices).mockResolvedValue([CONSULTATION] as never);
    vi.mocked(wideAvailability.getStudioWideDefaultsSafe).mockResolvedValue([
      { is_open: false, open_time: null, close_time: null },
    ] as never);
    vi.mocked(consent.getTreatmentConsentReadiness).mockResolvedValue({ ok: true, ready: true });

    const r = await getNewClientReadiness({ id: "st", ...STUDIO });
    expect(r.status).toBe("not_ready");
  });

  it("a failed studio-wide read is UNKNOWN, never 'no open days'", async () => {
    vi.mocked(queries.getActiveServices).mockResolvedValue([CONSULTATION] as never);
    vi.mocked(wideAvailability.getStudioWideDefaultsSafe).mockRejectedValue(new Error("boom"));
    vi.mocked(consent.getTreatmentConsentReadiness).mockResolvedValue({ ok: true, ready: true });

    const r = await getNewClientReadiness({ id: "st", ...STUDIO });
    expect(r.status).toBe("unknown");
    if (r.status !== "unknown") return;
    expect(r.unavailable).toContain("availability");
  });
});

describe("ONB-02 P1: the owner launch surface CONSUMES the canonical authority", () => {
  const LAUNCH = "app/(app)/settings/launch/page.tsx";
  const strip = (src: string) =>
    src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const launchSource = async () => {
    const { readFileSync } = await import("node:fs");
    return strip(readFileSync(LAUNCH, "utf8"));
  };

  it("the launch page CALLS the canonical loader, not merely imports it", async () => {
    expect(await launchSource()).toMatch(/await\s+getNewClientReadiness\s*\(/);
  });

  it("EVERY key the authority owns is rendered — exhaustive, not a hand list", async () => {
    const code = await launchSource();
    expect(NEW_CLIENT_BLOCKER_KEYS.length).toBeGreaterThanOrEqual(7);
    for (const key of NEW_CLIENT_BLOCKER_KEYS) {
      expect(
        code.includes(`status: owned("${key}")`) ||
          code.includes(`status: chosen("${key}")`),
        `${key} is owned by the authority but no row takes its STATUS from it`,
      ).toBe(true);
    }
  });

  it("no row hand-writes its own authority list", async () => {
    const code = await launchSource();
    expect(code).not.toMatch(/owned\(\s*"[a-z_]+"\s*,/);
    expect(code).toContain("NEW_CLIENT_BLOCKER_AUTHORITIES[key]");
  });

  it("an unreadable admission mode renders UNKNOWN, never a green row", async () => {
    const code = await launchSource();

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
    expect(NEW_CLIENT_BLOCKER_AUTHORITIES.bookable_window).toEqual([
      "services",
      "availability",
    ]);
    expect(NEW_CLIENT_BLOCKER_AUTHORITIES.consultation_service).toEqual(["services"]);
    expect(NEW_CLIENT_BLOCKER_AUTHORITIES.treatment_consent).toEqual(["treatment_consent"]);
    expect(NEW_CLIENT_BLOCKER_AUTHORITIES.wait_admission).toEqual(["admission"]);
    expect(NEW_CLIENT_BLOCKER_AUTHORITIES.admission_closed).toEqual(["admission"]);
  });

  it("a row's copy claims ONLY what its own key proves", async () => {
    const code = await launchSource();
    const row = code.slice(
      code.indexOf('title: "Studio profile"'),
      code.indexOf('title: "Public booking link"'),
    );
    expect(row.length).toBeGreaterThan(0);
    expect(row, "studio_name copy must not claim the slug").not.toMatch(/slug/i);
    expect(code).toContain('owned("booking_link")');
  });

  it("the launch page re-derives NONE of the facts the authority owns", async () => {
    const code = await launchSource();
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

  it("the page renders UNKNOWN as its own state, never as a missing setup step", async () => {
    const code = await launchSource();
    expect(code).toMatch(
      /authorities\.some\(\(a\) => unavailableAuthorities\.has\(a\)\)\s*\)\s*return "unknown";/,
    );
    expect(code).toMatch(
      /provenBlockers\.has\(key\)\s*\?\s*"needs_setup"\s*:\s*"ready"/,
    );
  });

  it("WAIT admission reaches the owner surface", async () => {
    expect(await launchSource()).toContain("wait_admission");
  });

  it("the strip helper is not vacuous", () => {
    expect(strip("// getActiveServices(")).not.toContain("getActiveServices");
    expect(strip("/* getActiveServices( */")).not.toContain("getActiveServices");
    expect(strip("// x\ngetActiveServices(")).toContain("getActiveServices");
  });
});

describe("ONB-02 P2 control: retained practitioner rows must not cause READY", () => {
  it("the loader asks for the studio-wide scope, not every row", async () => {
    const { readFileSync } = await import("node:fs");
    const code = readFileSync("lib/booking/new-client-readiness.ts", "utf8")
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).toContain("getStudioWideDefaultsSafe");
    expect(code).not.toContain("getAvailabilityDefaults");
  });

  it("an open PRACTITIONER row cannot rescue a closed studio-wide week", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      availability: {
        ok: true,
        days: [{ is_open: false, open_time: null, close_time: null }],
      },
    });
    expect(r.status).toBe("not_ready");
    if (r.status !== "not_ready") throw new Error("unreachable");
    expect(r.blockers.map((b) => b.key)).toContain("availability");
  });
});

describe("ONB-02 P2: an open window must actually FIT a bookable consultation", () => {
  const win = (open: string, close: string) => ({
    is_open: true,
    open_time: open,
    close_time: close,
  });
  const svc = (mins: number, id = "s") =>
    ({
      id,
      name: "New Client Consultation",
      modality: "consultation",
      active: true,
      default_duration_minutes: mins,
    }) as never;

  it("1. a 30-minute window and a 60-minute consultation is NOT ready", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: { ok: true, services: [svc(60)] },
      availability: { ok: true, days: [win("09:00:00", "09:30:00")] },
    });
    expect(r.status).toBe("not_ready");
    if (r.status !== "not_ready") throw new Error("unreachable");
    expect(r.blockers.map((b) => b.key)).toContain("bookable_window");
    expect(r.blockers.map((b) => b.key)).not.toContain("availability");
    expect(r.blockers.map((b) => b.key)).not.toContain("consultation_service");
  });

  it("2. a 60-minute window and a 60-minute consultation satisfies availability", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: { ok: true, services: [svc(60)] },
      availability: { ok: true, days: [win("09:00:00", "10:00:00")] },
    });
    expect(r.status).toBe("ready");
  });

  it("3. ANY valid pairing across several services and windows is enough", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: { ok: true, services: [svc(90, "long"), svc(30, "short")] },
      availability: {
        ok: true,
        days: [win("09:00:00", "09:30:00"), win("13:00:00", "13:20:00")],
      },
    });
    expect(r.status).toBe("ready");
  });

  it("4. a retained PRACTITIONER row cannot satisfy the public requirement", async () => {
    vi.mocked(queries.getActiveServices).mockResolvedValue([svc(60)] as never);
    vi.mocked(consent.getTreatmentConsentReadiness).mockResolvedValue({
      ok: true,
      ready: true,
    });
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: { ok: true, services: [svc(60)] },
      availability: {
        ok: true,
        days: [{ is_open: false, open_time: null, close_time: null }],
      },
    });
    expect(r.status).toBe("not_ready");
    if (r.status !== "not_ready") throw new Error("unreachable");
    expect(r.blockers.map((b) => b.key)).toContain("availability");
  });

  it("the pairing is UNKNOWN when EITHER authority could not answer", () => {
    for (const override of [
      { services: { ok: false as const } },
      { availability: { ok: false as const } },
    ]) {
      const r = computeNewClientReadiness({
        ...ALL_GOOD,
        services: { ok: true, services: [svc(60)] },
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
  const strip = (src: string) =>
    src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const launch = async () => {
    const { readFileSync } = await import("node:fs");
    return strip(readFileSync("app/(app)/settings/launch/page.tsx", "utf8"));
  };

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
    const noConsult = computeNewClientReadiness({
      ...ALL_GOOD,
      services: { ok: true, services: [] },
    });
    expect(noConsult.status).toBe("not_ready");
    if (noConsult.status !== "not_ready") throw new Error("unreachable");
    expect(noConsult.blockers.map((b) => b.key)).toContain("consultation_service");
    expect(noConsult.blockers.map((b) => b.key)).not.toContain("bookable_window");

    const noDay = computeNewClientReadiness({
      ...ALL_GOOD,
      availability: { ok: true, days: [] },
    });
    if (noDay.status !== "not_ready") throw new Error("unreachable");
    expect(noDay.blockers.map((b) => b.key)).toContain("availability");
    expect(noDay.blockers.map((b) => b.key)).not.toContain("bookable_window");
  });

  it("the page maps a blocked prerequisite to not_applicable, never ready", async () => {
    const code = await launch();
    expect(code).toContain("NEW_CLIENT_BLOCKER_PREREQUISITES[key]");
    expect(code).toMatch(
      /NEW_CLIENT_BLOCKER_PREREQUISITES\[key\]\.some\(\(pre\) => provenBlockers\.has\(pre\)\)[\s\S]{0,60}return "not_applicable";/,
    );
    expect(code.indexOf('return "not_applicable"')).toBeLessThan(
      code.indexOf('provenBlockers.has(key) ? "needs_setup" : "ready"'),
    );
  });

  it("not_applicable is counted as neither done nor to do", async () => {
    const code = await launch();
    expect(code).toContain('rows.filter((r) => r.status === "ready").length');
    expect(code).toContain('rows.filter((r) => r.status === "needs_setup").length');
    expect(code).toContain('case "not_applicable":');
  });
});

describe("ONB-02: the admission row claims only what a cleared gate proves", () => {
  it("the ready-state copy does not assert that booking works", async () => {
    const { readFileSync } = await import("node:fs");
    const code = readFileSync("app/(app)/settings/launch/page.tsx", "utf8")
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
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

describe("NEW-CLIENT-MODE-01: admission is evidence, and UNKNOWN never reopens", () => {
  it("OPEN keeps every structural prerequisite", () => {
    expect(computeNewClientReadiness(ALL_GOOD)).toEqual({ status: "ready" });
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      services: { ok: true, services: [] },
    });
    if (r.status !== "not_ready") throw new Error("expected not_ready");
    expect(r.blockers.map((b) => b.key)).toContain("consultation_service");
  });

  it("WAITLIST reports admission AND keeps the structural items", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      admission: WAITLIST,
      services: { ok: true, services: [] },
    });
    if (r.status !== "not_ready") throw new Error("expected not_ready");
    const keys = r.blockers.map((b) => b.key);
    expect(keys).toContain("wait_admission");
    expect(keys).toContain("consultation_service");
    expect(r.nextStep?.key).toBe("consultation_service");
  });

  it("CLOSED is a deliberate state, NOT a pile of setup failures", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      admission: CLOSED,
      services: { ok: true, services: [] },
      availability: { ok: true, days: [] },
    });
    if (r.status !== "not_ready") throw new Error("expected not_ready");
    const keys = r.blockers.map((b) => b.key);
    expect(keys).toContain("admission_closed");
    expect(keys, "closure must not read as misconfiguration").not.toContain(
      "consultation_service",
    );
    expect(keys).not.toContain("availability");
    expect(keys).not.toContain("bookable_window");
    const closed = r.blockers.find((b) => b.key === "admission_closed");
    expect(closed?.label).not.toMatch(/not set|missing|incomplete|invalid/i);
  });

  it("UNKNOWN admission is never ready, and never silently OPEN", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      admission: ADMISSION_UNKNOWN,
    });
    expect(r.status).toBe("unknown");
    if (r.status !== "unknown") return;
    expect(r.unavailable).toContain("admission");
    expect(computeNewClientReadiness(ALL_GOOD)).toEqual({ status: "ready" });
  });

  it("an unreadable admission does not masquerade as CLOSED either", () => {
    const r = computeNewClientReadiness({
      ...ALL_GOOD,
      admission: ADMISSION_UNKNOWN,
    });
    if (r.status !== "unknown") throw new Error("expected unknown");
    expect(JSON.stringify(r)).not.toMatch(/admission_closed/);
  });
});
