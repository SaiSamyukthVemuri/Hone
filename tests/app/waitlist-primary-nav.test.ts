import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { OverviewSection } from "@/lib/settings/overview";
import {
  NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV,
  NEW_CLIENT_WAITLIST_SLUGS_ENV,
} from "@/lib/booking/new-client-waitlist";
import { isCurrentSection } from "@/app/(app)/PrimaryNavLink";
const SLUG_A = "studio-a";
const SLUG_B = "studio-b";
const scenario = {
  studio: "A" as "A" | "B",
  role: "owner" as string,
  rows: [] as Array<{ studio_id: string; status: string }>,
  error: null as null | { code: string },
  countCalls: 0,
  countThrows: false,
};
const idOf = () => (scenario.studio === "A" ? "studio-id-a" : "studio-id-b");
const slugOf = () => (scenario.studio === "A" ? SLUG_A : SLUG_B);
const admission: { value: { ok: boolean; mode?: string; source?: string } } = { value: { ok: true, mode: "open", source: "persisted" } };
vi.mock("@/lib/booking/new-client-admission", async (orig) => ({
  ...(await orig<typeof import("@/lib/booking/new-client-admission")>()),
  getNewClientAdmissionMode: vi.fn(async () => admission.value),
}));
vi.mock("@/lib/booking/new-client-readiness", () => ({ getNewClientReadiness: async () => ({ status: "unknown", unavailable: [] }) }));
vi.mock("@/lib/supabase/queries", () => {
  const identity = async () => ({
    practitioner: { id: "prac-1", role: scenario.role, user_id: "user-1" },
    studio: { id: idOf(), slug: slugOf(), name: "Synthetic Studio" },
  });
  return { getCurrentPractitionerWithStudio: identity, requirePractitionerWithStudio: identity };
});
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from() {
      const filters: Array<[string, string, unknown]> = [];
      const builder = {
        select: () => builder,
        eq: (c: string, v: unknown) => (filters.push(["eq", c, v]), builder),
        in: (c: string, v: unknown[]) => (filters.push(["in", c, v]), builder),
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          scenario.countCalls += 1;
          if (scenario.countThrows) return Promise.reject(new Error("count transport failure")).then(resolve, reject);
          if (scenario.error) return Promise.resolve({ data: null, count: null, error: scenario.error }).then(resolve, reject);
          const n = scenario.rows.filter((r) => filters.every(([op, c, v]) => (op === "eq" ? (r as Record<string, unknown>)[c] === v : (v as unknown[]).includes((r as Record<string, unknown>)[c])))).length;
          return Promise.resolve({ data: null, count: n, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { throw new Error("service-role client used by the shell"); } }));
const envKeys = [NEW_CLIENT_WAITLIST_SLUGS_ENV, NEW_CLIENT_WAITLIST_DURABLE_SLUGS_ENV];
let saved: Array<readonly [string, string | undefined]> = [];
const setFlags = (on: boolean) => { for (const k of envKeys) { if (on) process.env[k] = `${SLUG_A},${SLUG_B}`; else delete process.env[k]; } };
async function settingsTabShown() {
  const { default: SettingsLayout } = await import("@/app/(app)/settings/layout");
  const layout = await SettingsLayout({ children: null });
  const sections: OverviewSection[] = layout.props.sections;
  return sections.some(section =>
    section.links.some(link => link.href === "/waitlist" && link.label === "Waitlist"),
  );
}
async function navShown() {
  const { showWaitlistInPrimaryNav } = await import("@/lib/settings/nav-registry");
  return showWaitlistInPrimaryNav({ role: scenario.role === "owner" ? "owner" : "practitioner", studio: { id: idOf(), slug: slugOf(), name: "Synthetic Studio" } as never });
}
beforeEach(() => {
  saved = envKeys.map((k) => [k, process.env[k]] as const);
  Object.assign(scenario, { studio: "A", role: "owner", rows: [], error: null, countCalls: 0, countThrows: false });
  admission.value = { ok: true, mode: "open", source: "persisted" };
  setFlags(false);
});
afterEach(() => { for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } vi.restoreAllMocks(); });
describe("the main navigation entry follows the Settings tab's rule, exactly", () => {
  const modes = [
    { mode: "open" }, { mode: "waitlist" }, { mode: "closed" },
  ];
  const rowSets: Array<[string, Array<{ studio_id: string; status: string }>]> = [
    ["no entries", []],
    ["an active entry in this studio", [{ studio_id: "studio-id-a", status: "waiting" }]],
    ["only removed/converted history", [{ studio_id: "studio-id-a", status: "removed" }, { studio_id: "studio-id-a", status: "converted" }]],
    ["an active entry in ANOTHER studio", [{ studio_id: "studio-id-b", status: "waiting" }]],
  ];
  for (const role of ["owner", "member"]) for (const flags of [true, false]) for (const m of modes) for (const [label, rows] of rowSets) {
    if (role === "member" && !(flags && m.mode === "waitlist" && label === "an active entry in this studio")) continue;
    it(`role ${role}, flags ${flags ? "on" : "off"}, admission ${m.mode}, ${label}: nav == settings tab`, async () => {
      scenario.role = role; scenario.rows = rows; setFlags(flags);
      admission.value = { ok: true, mode: m.mode, source: "persisted" };
      expect(await navShown()).toBe(await settingsTabShown());
    });
  }
  it("anti-vacuity: the matrix includes both a shown and a hidden answer", async () => {
    scenario.rows = [{ studio_id: "studio-id-a", status: "waiting" }];
    expect(await navShown()).toBe(true);
    scenario.rows = [];
    expect(await navShown()).toBe(false);
  });
});
describe("enabled, disabled, Closed, roles, studio switching, failure", () => {
  it("enabled (waitlist mode, durable): shown for an owner", async () => {
    admission.value = { ok: true, mode: "waitlist", source: "persisted" };
    expect(await navShown()).toBe(true);
  });
  it("admission CLOSED does not hide it while the studio has a queue", async () => {
    admission.value = { ok: true, mode: "closed", source: "persisted" };
    scenario.rows = [{ studio_id: "studio-id-a", status: "invited" }];
    expect(await navShown()).toBe(true);
  });
  it("disabled and no queue: hidden", async () => {
    expect(await navShown()).toBe(false);
  });
  it("a practitioner never sees it, even with a queue and the feature on", async () => {
    scenario.role = "member"; scenario.rows = [{ studio_id: "studio-id-a", status: "waiting" }];
    admission.value = { ok: true, mode: "waitlist", source: "persisted" };
    expect(await navShown()).toBe(false);
  });
  it("studio switching: the answer is for the CURRENT studio only", async () => {
    scenario.rows = [{ studio_id: "studio-id-a", status: "waiting" }];
    scenario.studio = "A"; expect(await navShown()).toBe(true);
    scenario.studio = "B"; expect(await navShown()).toBe(false);
    scenario.studio = "A"; expect(await navShown()).toBe(true);
  });
  it("a failed read hides it and does not throw", async () => {
    scenario.rows = [{ studio_id: "studio-id-a", status: "waiting" }]; scenario.error = { code: "42501" };
    await expect(navShown()).resolves.toBe(false);
  });
  it("an admission lookup that throws hides it and does not throw", async () => {
    const mod = await import("@/lib/booking/new-client-admission");
    vi.mocked(mod.getNewClientAdmissionMode).mockRejectedValueOnce(new Error("boom"));
    await expect(navShown()).resolves.toBe(false);
  });
});
describe("HON-195: the admission read and the queue count run together", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  async function withHeldAdmission(value: typeof admission.value) {
    const mod = await import("@/lib/booking/new-client-admission");
    let release!: () => void;
    const held = new Promise<typeof admission.value>((r) => { release = () => r(value); });
    vi.mocked(mod.getNewClientAdmissionMode).mockImplementationOnce(() => held as never);
    const answer = navShown();
    await flush();
    const countStartedWhileAdmissionHeld = scenario.countCalls;
    release();
    return { countStartedWhileAdmissionHeld, shown: await answer };
  }
  it("the count query starts while the admission read is still pending", async () => {
    scenario.rows = [{ studio_id: "studio-id-a", status: "waiting" }];
    const { countStartedWhileAdmissionHeld, shown } = await withHeldAdmission({ ok: true, mode: "open", source: "persisted" });
    expect(countStartedWhileAdmissionHeld).toBe(1);
    expect(shown).toBe(true);
  });
  it("live waitlist: shown, with or without entries", async () => {
    expect((await withHeldAdmission({ ok: true, mode: "waitlist", source: "persisted" })).shown).toBe(true);
    scenario.rows = [{ studio_id: "studio-id-a", status: "waiting" }];
    expect((await withHeldAdmission({ ok: true, mode: "waitlist", source: "persisted" })).shown).toBe(true);
  });
  it("not live: shown with an active entry, hidden without one", async () => {
    scenario.rows = [{ studio_id: "studio-id-a", status: "invited" }];
    expect((await withHeldAdmission({ ok: true, mode: "closed", source: "persisted" })).shown).toBe(true);
    scenario.rows = [];
    expect((await withHeldAdmission({ ok: true, mode: "closed", source: "persisted" })).shown).toBe(false);
  });
  it("a count that rejects does not hide a live waitlist, and hides a non-live one", async () => {
    scenario.countThrows = true;
    await expect(withHeldAdmission({ ok: true, mode: "waitlist", source: "persisted" })).resolves.toMatchObject({ shown: true });
    scenario.rows = [{ studio_id: "studio-id-a", status: "waiting" }];
    await expect(withHeldAdmission({ ok: true, mode: "open", source: "persisted" })).resolves.toMatchObject({ shown: false });
  });
});
describe("placement and target (read from the real shell source)", () => {
  const layout = readFileSync("app/(app)/layout.tsx", "utf8");
  const mobile = readFileSync("app/(app)/MobileMenu.tsx", "utf8");
  it("desktop: Waitlist sits between Calendar and Records, links to the existing page, and is conditional", () => {
    const cal = layout.indexOf('testId="nav-calendar"');
    const wl = layout.indexOf('testId="nav-waitlist"');
    const rec = layout.indexOf('testId="nav-records"');
    expect(cal).toBeGreaterThan(-1);
    expect(wl).toBeGreaterThan(cal);
    expect(rec).toBeGreaterThan(wl);
    expect(layout).toMatch(/\{showWaitlist && \(\s*<PrimaryNavLink\s+href=\{WAITLIST_PATH\}/);
  });
  it("mobile: Waitlist sits between Calendar and Records, only when shown, and defaults to hidden", () => {
    expect(mobile).toMatch(/\{ href: "\/calendar", label: "Calendar" \},\s*\.\.\.\(showWaitlist \? \[\{ href: WAITLIST_PATH, label: "Waitlist" \}\] : \[\]\),\s*\{ href: "\/records", label: "Records" \}/);
    expect(mobile).toMatch(/showWaitlist = false/);
    expect(layout).toMatch(/<HeaderCluster[\s\S]*?showWaitlist=\{showWaitlist\}/);
    expect(readFileSync("app/(app)/HeaderCluster.tsx", "utf8")).toMatch(/<MobileMenu[\s\S]*?showWaitlist=\{showWaitlist\}/);
  });
  it("one decision feeds both menus, from the Settings tab's own function, with no second rule", () => {
    expect(layout.match(/showWaitlistInPrimaryNav\(/g) ?? []).toHaveLength(1);
    expect(layout).not.toMatch(/hasActiveWaitlistEntries|newClientWaitlistCommitIsDurable|getNewClientAdmissionMode/);
    const registry = readFileSync("lib/settings/nav-registry.ts", "utf8");
    expect(registry).toMatch(/visibleWhen: waitlistVisible/);
    expect(registry).toMatch(/showWaitlistInPrimaryNav[\s\S]*?waitlistVisible\(ctx\)/);
  });
  it("the standalone route uses the owner-gated queue", () => {
    expect(readFileSync("app/(app)/waitlist/page.tsx", "utf8")).toContain("@/app/(app)/settings/waitlist/page");
    expect(readFileSync("app/(app)/settings/waitlist/page.tsx", "utf8")).toContain("requirePractitionerWithStudio");
  });
});
describe("active styling: the section stays lit on every waitlist subpage", () => {
  const href = "/waitlist";
  it.each(["/waitlist", "/waitlist/", "/waitlist/search"])(
    "%s is current", (p) => expect(isCurrentSection(p, href, "section")).toBe(true),
  );
  it.each(["/settings/booking", "/waitlisted", null])(
    "%s is not current", (p) => expect(isCurrentSection(p as string | null, href, "section")).toBe(false),
  );
});
describe("receptionists never reach this navigation, and the gate is false for them anyway", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("no runtime code outside the export registry and generated types reads the receptionist table, so no desk surface renders this layout", () => {
    for (const f of ["app/(app)/layout.tsx", "app/(app)/MobileMenu.tsx", "lib/settings/nav-registry.ts", "lib/supabase/queries.ts"]) {
      expect(read(f), f).not.toMatch(/studio_receptionists/);
    }
  });
  it("a role that is not 'owner' (including 'receptionist', an empty string or an unknown one) is hidden", async () => {
    scenario.rows = [{ studio_id: "studio-id-a", status: "waiting" }];
    admission.value = { ok: true, mode: "waitlist", source: "persisted" };
    for (const role of ["receptionist", "", "admin", "OWNER", "member"]) {
      scenario.role = role;
      expect(await navShown(), `role ${JSON.stringify(role)}`).toBe(false);
    }
  });
});
describe("the gate runs WITH the shell's other reads, not ahead of them, and is measured", () => {
  const layout = readFileSync("app/(app)/layout.tsx", "utf8");
  it("it is inside the support-reads Promise.all, under its own span", () => {
    expect(layout).toMatch(
      /const \[unreadPersisted, overdueDisinfectantCount, showWaitlist\] = await timed\(\s*"shell\.support-reads",\s*\(\) =>\s*Promise\.all\(\[[\s\S]*?timed\("shell\.waitlist-nav", \(\) =>\s*showWaitlistInPrimaryNav\(/,
    );
  });
  it("the span is declared in the closed list of telemetry names", () => {
    expect(readFileSync("lib/observability/perf-timing.ts", "utf8")).toMatch(/"shell\.support-reads",\s*"shell\.waitlist-nav",/);
  });
});

describe("navigation can reuse the signed-in studio snapshot", () => {
  async function shown(mode: string, at: string | null | undefined, role: "owner" | "practitioner" = "owner") {
    const { showWaitlistInPrimaryNav } = await import("@/lib/settings/nav-registry");
    return showWaitlistInPrimaryNav({ role, studio: {
      id: idOf(), slug: slugOf(), name: "Synthetic Studio",
      new_client_admission_mode: mode, new_client_admission_mode_set_at: at,
    } as never });
  }

  it("a durable waitlist requires no further reads for the navigation link", async () => {
    const { getNewClientAdmissionMode } = await import("@/lib/booking/new-client-admission");
    vi.mocked(getNewClientAdmissionMode).mockClear();
    expect(await shown("waitlist", "2026-12-01")).toBe(true);
    expect(await shown("waitlist", "2026-12-01", "practitioner")).toBe(false);
    expect(scenario.countCalls).toBe(0);
    expect(getNewClientAdmissionMode).not.toHaveBeenCalled();
  });
  it("uses the current studio's queue when admission is closed", async () => {
    const { getNewClientAdmissionMode } = await import("@/lib/booking/new-client-admission");
    vi.mocked(getNewClientAdmissionMode).mockClear();
    scenario.rows = [{ studio_id: "studio-id-a", status: "waiting" }];
    expect(await shown("closed", "2026-12-01")).toBe(true);
    scenario.studio = "B";
    expect(await shown("closed", "2026-12-01")).toBe(false);
    expect(scenario.countCalls).toBe(2);
    expect(getNewClientAdmissionMode).not.toHaveBeenCalled();
  });
  it("preserves legacy flag rules and rereads partial snapshots", async () => {
    setFlags(true);
    expect(await shown("open", null)).toBe(true);
    expect(await shown("open", "2026-12-01")).toBe(false);
    admission.value = { ok: true, mode: "waitlist", source: "persisted" };
    expect(await shown("open", undefined)).toBe(true);
  });
});
