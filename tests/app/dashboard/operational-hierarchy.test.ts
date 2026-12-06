import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dayHeading } from "@/lib/dashboard/day-navigation";
import { join } from "node:path";
import { COMPOSED_DASHBOARD } from "./helpers/composed-dashboard";

const DASH = COMPOSED_DASHBOARD;

function stripComments(src: string): string {
  return src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
}

const DASH_CODE = stripComments(DASH);

function at(marker: string | RegExp): number {
  const src = DASH;
  if (typeof marker === "string") {
    const first = src.indexOf(marker);
    expect(first, `marker not found: ${marker}`).toBeGreaterThan(-1);
    expect(
      src.indexOf(marker, first + 1),
      `marker must be unique: ${marker}`,
    ).toBe(-1);
    return first;
  }
  const all = [...src.matchAll(new RegExp(marker.source, `${marker.flags}g`))];
  expect(all, `marker not found: ${marker}`).toHaveLength(1);
  return all[0].index!;
}

const TODAY = "{dayHeading(selectedDayLocal, todayLocal)}";
const TODO = 'id="needs-attention-heading"';
const BIRTHDAYS = "<BirthdaysThisMonth";
const SNAPSHOT = "<PracticeSnapshot";

function pageHeadings(): string[] {
  return [...DASH.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => {
    const text = m[1].trim();
    if (text !== TODAY) return text;
    const d = "2026-08-20";
    return dayHeading(d, d);
  });
}

describe("dashboard hierarchy — Today, then To do, then Birthdays", () => {
  it("Today comes before To do", () => {
    expect(at(TODAY)).toBeLessThan(at(TODO));
  });

  it("To do comes before Birthdays", () => {
    expect(at(TODO)).toBeLessThan(at(BIRTHDAYS));
  });

  it("the full operational order holds end to end", () => {
    const order = [at(TODAY), at(TODO), at(BIRTHDAYS)];
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("Today is the FIRST section heading on the page", () => {
    const h2s = pageHeadings();
    expect(h2s.length).toBeGreaterThanOrEqual(3);
    expect(h2s[0]).toBe("Today");
  });

  it("the page's own top-level headings are exactly Today, Needs attention, Birthdays this month", () => {
    const h2s = pageHeadings();
    expect(h2s).toEqual(["Today", "Needs attention", "Birthdays this month"]);
  });

  it("the demoted Practice Snapshot still has a heading of its OWN", () => {
    const snapshot = readFileSync(
      join(process.cwd(), "app/(app)/dashboard/practice-snapshot.tsx"),
      "utf8",
    );
    expect(snapshot).toMatch(/<h2 className="text-lg font-medium">Practice snapshot<\/h2>/);
    expect(snapshot).toMatch(/export function PracticeSnapshot[\s\S]{0,1200}?<section/);
  });
});

describe("dashboard hierarchy — reporting and setup are DEMOTED, not deleted", () => {
  it("the Practice Snapshot sits below Birthdays", () => {
    expect(at(BIRTHDAYS)).toBeLessThan(at(SNAPSHOT));
  });

  it("the Getting started card sits below the operational sections", () => {
    expect(at(BIRTHDAYS)).toBeLessThan(at("{isOwner && !onboardingV2On && !setupComplete && ("));
  });

  it("the booking setup card sits below Birthdays", () => {
    expect(at(BIRTHDAYS)).toBeLessThan(at("<BookingSetupCard"));
  });

  it("the onboarding v2 surface still sits ABOVE Today", () => {
    expect(at("{onboarding && (")).toBeLessThan(at(TODAY));
  });
});

describe("dashboard cleanup — completed setup and pilot tooling do not render", () => {
  it("D2: the booking setup card is gated on readiness NOT being ready", () => {
    expect(DASH).toMatch(
      /isOwner &&\s*readiness &&\s*readiness\.status !== "ready" &&\s*setupCard\.kind !== "paused_by_owner" && \(/,
    );
    const cardRaw = readFileSync(
      join(process.cwd(), "app/(app)/dashboard/BookingSetupCard.tsx"),
      "utf8",
    );
    expect(cardRaw).toMatch(/if \(readiness\.status === "ready"\) return null;/);
    const card = stripComments(cardRaw);
    expect(card).not.toMatch(/Booking page ready/);
    expect(card).not.toMatch(/Your public booking page is live/);
    expect(card).not.toMatch(/<BookingLinkCard/);
    expect(DASH_CODE).not.toMatch(/Booking page ready/);
  });

  it("D2: derived readiness stays the ONLY authority — no new completion flag", () => {
    expect(DASH).toMatch(/await bookingReadiness/);
    expect(DASH).not.toMatch(/computeBookingReadiness\(/);
    const page = readFileSync(
      join(process.cwd(), "app/(app)/dashboard/page.tsx"),
      "utf8",
    );
    expect(page).toMatch(/getNewClientReadiness\(studio\)/);
    expect(page).not.toMatch(/computeBookingReadiness\(/);
    expect(DASH).not.toMatch(/booking_setup_complete|bookingSetupComplete|booking_ready\b/);

    const legacy = readFileSync(join(process.cwd(), "lib/booking/readiness.ts"), "utf8");
    expect(legacy).toMatch(/const allRequiredOk = items\.every\(\(it\) => !it\.required \|\| it\.ok\);/);
    const canonical = readFileSync(
      join(process.cwd(), "lib/booking/new-client-readiness.ts"),
      "utf8",
    );
    expect(canonical).toMatch(/export async function getNewClientReadiness\(/);
  });

  it("D2: the incomplete state and the booking link's real homes all survive", () => {
    const card = readFileSync(
      join(process.cwd(), "app/(app)/dashboard/BookingSetupCard.tsx"),
      "utf8",
    );
    expect(card).toContain('"Before you can take a new client"');
    expect(card).toMatch(/<h2[^>]*id="booking-setup-heading"[\s\S]{0,80}\{heading\}/);
    expect(card).toMatch(/readiness\.blockers\.map/);
    expect(card).toMatch(/href=\{blocker\.href\}/);
    const cardCode = card
      .replace(/^[ \t]*\/\/.*$/gm, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(cardCode).not.toMatch(/NEW_CLIENT_BLOCKER_KEYS/);
    expect(cardCode).not.toMatch(/item\.ok/);
    expect(cardCode).toContain("readiness.blockers.map");
    for (const f of [
      "app/(app)/settings/booking/BookingView.tsx",
      "app/(app)/settings/availability/AvailabilityClient.tsx",
    ]) {
      expect(readFileSync(join(process.cwd(), f), "utf8")).toMatch(
        /<BookingLinkCard/,
      );
    }
  });

  it("D3: a COMPLETED setup renders no Getting Started card or footer", () => {
    expect(DASH_CODE).not.toMatch(/\{!onboardingV2On && setupComplete && \(/);
    expect(DASH_CODE).not.toMatch(/Setup complete\./);
    expect(DASH_CODE).not.toMatch(/Getting started checklist/);
    expect(DASH_CODE.match(/href="\/getting-started"/g) ?? []).toHaveLength(1);
  });

  it("D3: incomplete onboarding STILL gets its assistance, both systems", () => {
    expect(DASH).toMatch(/\{isOwner && !onboardingV2On && !setupComplete && \(/);
    expect(DASH).toMatch(/const setupComplete =/);
    expect(DASH).toContain("<OnboardingSurface");
    const surface = readFileSync(
      join(process.cwd(), "app/(app)/dashboard/onboarding/OnboardingSurface.tsx"),
      "utf8",
    );
    expect(surface).toMatch(
      /\{!model\.isComplete && !completedLocally && \(\s*<OnboardingProgressCard/,
    );
    expect(surface).toMatch(/if \(res\.ok\) setCompletedLocally\(true\)/);
    expect(surface).not.toMatch(/setCompletedLocally\(true\);?\s*\n?\s*\}?\s*startTransition/);
  });

  it("D3: the dedicated Getting Started route stays reachable and deliberate", () => {
    expect(existsSync(join(process.cwd(), "app/(app)/getting-started/page.tsx"))).toBe(
      true,
    );
    for (const f of ["app/(app)/AccountMenu.tsx", "app/(app)/MobileMenu.tsx"]) {
      expect(
        readFileSync(join(process.cwd(), f), "utf8"),
        `${f} must keep the Getting Started entry`,
      ).toMatch(/href: "\/getting-started"/);
    }
  });

  it("D4: Pilot Learning does not render on the Dashboard, in any form", () => {
    for (const marker of [
      "PilotLearningCard",
      "pilot-learning",
      "Pilot learning",
      "Send it to Sam",
      "Know another electrologist",
      "Send feedback",
    ]) {
      expect(
        DASH_CODE,
        `${marker} must not appear on the dashboard`,
      ).not.toContain(marker);
    }
    expect(
      existsSync(join(process.cwd(), "app/(app)/dashboard/pilot-learning.tsx")),
    ).toBe(false);
  });

  it("D4: the SHARED feedback helper survives, but NO Dashboard footer does", () => {
    expect(existsSync(join(process.cwd(), "lib/pilot/feedback-mailto.ts"))).toBe(true);
    const page = COMPOSED_DASHBOARD
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
    expect(page).not.toMatch(/<PilotFeedbackPrompt/);
  });

  it("no replacement card was introduced for anything removed", () => {
    const h2s = pageHeadings();
    expect(h2s).toEqual(["Today", "Needs attention", "Birthdays this month"]);
  });
});

describe("dashboard hierarchy — the To do section owns the actionable work", () => {
  function todoSection(): string {
    const h = at(TODO);
    const open = DASH.lastIndexOf("<section", h);
    expect(open, "the To do heading must be inside a <section>").toBeGreaterThan(-1);
    let depth = 0;
    const re = /<section\b|<\/section>/g;
    re.lastIndex = open;
    let m: RegExpExecArray | null;
    while ((m = re.exec(DASH)) !== null) {
      depth += m[0] === "</section>" ? -1 : 1;
      if (depth === 0) return DASH.slice(open, m.index + m[0].length);
    }
    throw new Error("unbalanced <section> around the To do heading");
  }

  it("the ONE To-do list is CONTAINED by the To do section element", () => {
    expect(todoSection()).toContain("<NeedsAttentionSection");
  });

  it("there is exactly ONE To-do list, rendered once", () => {
    expect(DASH.match(/<NeedsAttentionSection/g) ?? []).toHaveLength(1);
  });

  it("the four independent visible sub-sections are GONE", () => {
    for (const marker of [
      "<ActionNeeded",
      "<FollowUpAssistantCard",
      "<SuppliesExpiringCard",
    ]) {
      expect(DASH, `${marker} must no longer be rendered`).not.toContain(marker);
    }
    expect(DASH).not.toMatch(/<NeedsAttention(?![A-Za-z])/);
    for (const f of [
      "app/(app)/dashboard/follow-up-assistant.tsx",
      "app/(app)/dashboard/supplies-expiring.tsx",
    ]) {
      expect(existsSync(join(process.cwd(), f)), `${f} should be deleted`).toBe(
        false,
      );
    }
  });

  it("the To do section still stops before Birthdays", () => {
    const sec = todoSection();
    expect(sec.length).toBeGreaterThan(200);
    expect(sec).not.toContain("<BirthdaysThisMonth");
    expect(sec).not.toContain("<PracticeSnapshot");
  });

  it("the To do section is UNCONDITIONAL — no role or flag can empty it", () => {
    const sec = todoSection();
    const open = DASH.lastIndexOf("<section", at(TODO));
    const beforeTag = DASH.slice(Math.max(0, open - 120), open);
    expect(
      beforeTag,
      "the To do section must not be wrapped in a conditional",
    ).not.toMatch(/\{[^{}]*&&\s*$/);
    const beforeHeading = sec.slice(0, sec.indexOf("Needs attention"));
    expect(beforeHeading, "the To do heading must not be conditionally rendered").not.toMatch(
      /\{\s*[A-Za-z0-9_.!]+\s*&&/,
    );
    for (const marker of ["<NeedsAttentionSection"]) {
      const line = sec.slice(sec.lastIndexOf("\n", sec.indexOf(marker)), sec.indexOf(marker));
      expect(line, `${marker} must not be gated`).not.toMatch(/&&/);
    }
  });

  it("To do owns the only heading in the group — the list adds NO sub-headings", () => {
    const list = readFileSync(
      join(process.cwd(), "app/(app)/dashboard/needs-attention-panel.tsx"),
      "utf8",
    );
    expect(list).not.toMatch(/<h[1-6]/);
    const sec = todoSection();
    expect(sec.match(/<h2/g) ?? []).toHaveLength(1);
    expect(sec).not.toMatch(/<h3/);
  });

  it("the duplicate attention surfaces are gone from the snapshot entirely", () => {
    const snapshot = readFileSync(
      join(process.cwd(), "app/(app)/dashboard/practice-snapshot.tsx"),
      "utf8",
    );
    expect(snapshot).toMatch(/export function PracticeSnapshot\(\{\s*\n\s*metrics,\s*\n\s*livemode/);
    expect(DASH).not.toMatch(/<PracticeSnapshot[^/]*attention=/);
    expect(snapshot).not.toMatch(/export function ActionNeeded/);
    expect(snapshot).not.toMatch(/ClientsNeedingAttention/);
  });

  it("every row grammar question is answered by the ONE model", () => {
    const model = readFileSync(
      join(process.cwd(), "lib/dashboard/todo-model.ts"),
      "utf8",
    );
    for (const field of ["subject", "reason", "action"]) {
      expect(model, `the model must define ${field}`).toMatch(
        new RegExp(`${field}[?]?:`),
      );
    }
    const list = readFileSync(
      join(process.cwd(), "app/(app)/dashboard/needs-attention-panel.tsx"),
      "utf8",
    );
    for (const field of [
      "item.subject.label",
      "item.reason",
      "item.action.label",
      "item.action.href",
    ]) {
      expect(list, `the list must render ${field}`).toContain(field);
    }
  });
});

describe("dashboard hierarchy — no new data loading", () => {
  it.each([
    ["getPracticeDashboardMetrics", /getPracticeDashboardMetrics\(/g],
    ["getMissingRecordsAssistant", /getMissingRecordsAssistant\(/g],
    ["getExpiringSterileItems", /getExpiringSterileItems\(/g],
    ["getClientBirthdaysForMonth", /getClientBirthdaysForMonth\(/g],
    ["buildDashboardTodo", /buildDashboardTodo\(/g],
  ])("%s is called exactly once", (_name, re) => {
    expect(DASH.match(re) ?? []).toHaveLength(1);
  });

  it("today's appointments are still fetched in ONE batched select", () => {
    expect(DASH).toMatch(/\.from\("appointments"\)/);
    expect(DASH.match(/\.from\("appointments"\)/g) ?? []).toHaveLength(1);
    expect(DASH).toMatch(
      /client:clients\((?:[^)]|\$\{preferredNameColumn\(includePreferred\)\})*\), service:services\([^)]*\), practitioner:practitioners!appointments_practitioner_same_studio_fk\(/,
    );
  });

  it("no loader is invoked from inside a map over appointments", () => {
    const map = DASH.slice(
      DASH.indexOf("const todayWorkflowInputs"),
      DASH.indexOf("const todayWorkflow ="),
    );
    expect(map.length).toBeGreaterThan(0);
    expect(map).not.toMatch(/await /);
    expect(map).not.toMatch(/supabase\./);
  });
});

describe("dashboard hierarchy — nothing operational was removed", () => {
  it.each([
    "<OnboardingSurface",
    "<NeedsAttentionSection",
    "<BookingSetupCard",
    "<BirthdaysThisMonth",
    "<PracticeSnapshot",
    "<PilotFeedbackPrompt",
    "<AppointmentCheckoutCell",
    "<DashboardGreeting",
  ])("%s is still rendered", (marker) => {
    expect(DASH).toContain(marker);
    const i = DASH.indexOf(marker);
    const preceding = DASH.slice(Math.max(0, i - 200), i);
    expect(preceding, `${marker} must not be dead-coded`).not.toMatch(/\{\s*false\s*&&/);
    const lastOpen = preceding.lastIndexOf("{/*");
    if (lastOpen !== -1) {
      expect(
        preceding.slice(lastOpen).includes("*/"),
        `${marker} must not be inside a comment`,
      ).toBe(true);
    }
  });

  it("Birthdays is rendered unconditionally — relationship context is not owner-gated", () => {
    const i = at("<BirthdaysThisMonth");
    const line = DASH.slice(DASH.lastIndexOf("\n", i), i);
    expect(line, "Birthdays must not be behind a && guard").not.toMatch(/&&/);
  });

  it("Today still renders appointments, intake actions and treatment memory", () => {
    expect(DASH).toMatch(/todayWorkflowByAppointment|todayWorkflow/);
    expect(DASH).toMatch(/resolveTodayIntakeAction/);
    expect(DASH).toMatch(/getBeforeTodayPreviews/);
    expect(DASH).toMatch(/getPinnedNotesByClient/);
  });

  it("the dashboard page never WRITES an appointment, by any route", () => {
    const chains = [...DASH.matchAll(/\.from\(\s*["']appointments["']\s*\)/g)];
    expect(chains.length, "one batched read, no more").toBe(1);
    for (const c of chains) {
      const rest = DASH.slice(c.index!, DASH.indexOf(";", c.index!));
      expect(rest, "the appointments query must be read-only").not.toMatch(
        /\.(insert|update|delete|upsert)\s*\(/,
      );
    }
    expect(DASH).not.toMatch(/=\s*supabase\s*\n?\s*\.from\(\s*["']appointments["']/);
    expect(DASH).not.toMatch(/createAdminClient/);
    expect(DASH).not.toMatch(/appointment-repair/);
    expect(DASH).not.toMatch(/\.rpc\(\s*["'][^"']*appointment/i);
  });

  it("no async work is introduced inside the appointment RENDER map", () => {
    const start = DASH.indexOf("{visibleAppointments.map((appt) => (");
    expect(start).toBeGreaterThan(-1);
    const region = DASH.slice(start, DASH.indexOf("</ul>", start));
    expect(region.length).toBeGreaterThan(0);
    expect(region, "no await inside the render map").not.toMatch(/\bawait\b/);
    expect(region, "no query inside the render map").not.toMatch(/supabase\.|\.from\(/);
  });
});
