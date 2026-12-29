import { createClient } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { replayPair } from "../../helpers/replay";
import { chooseOverviewAction, chooseTodayViewAction, chooseAttentionAction } from "@/app/(app)/dashboard/choice-actions";
import { signOut } from "@/app/(app)/dashboard/actions";
import { signOutFromGate, switchStudioAction } from "@/app/(auth)/no-access/actions";
import { openRecordInStudioAction } from "@/app/(app)/open-record-in-studio-action";
import { chooseDeskStudioAction } from "@/lib/desk/choose-actions";
import { openOwnedStudio } from "@/app/signup/existing-actions";
import { portalLogoutAction, portalSwitchAction } from "@/app/portal/logout/actions";
import { saveSoundPreferencesAction } from "@/app/(app)/sound-actions";
import { setChartingViewAction } from "@/app/(app)/charting-view-actions";
import { defaultSoundPreferences, readSoundPreferences } from "@/lib/sounds/preferences";
import { notificationsViewer } from "@/lib/notifications/viewer";
import * as onboarding from "@/app/(app)/dashboard/onboarding-actions";

const studio = "10000000-0000-4000-8000-000000000001";
const record = "10000000-0000-4000-8000-000000000002";
const actor = { studio: { id: studio, onboarding_v2_enabled: true, timezone: "America/Chicago" },
  practitioner: { id: "p", user_id: "u", role: "owner" } };
type Row = Record<string, unknown>;
let metadata: Row, progress: Row, details: Row;
let signedIn: boolean, portal: boolean, selected: string | null;
const cookies = new Map<string,string>();
const capture = vi.fn();
vi.mock("next/headers", () => ({ cookies: async () => ({ set: ({ name, value }: { name: string; value: string }) => cookies.set(name, value) }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => actor,
  requirePractitionerWithStudio: async () => actor,
  listActiveStudioMemberships: async () => [{ studioId: studio }],
}));
vi.mock("@/lib/supabase/selected-studio", () => ({ setSelectedStudioId: async (id: string) => { selected = id; } }));
vi.mock("@/lib/portal/session", () => ({ destroyPortalSession: async () => { portal = false; } }));
vi.mock("@/lib/desk/guard", () => ({ requireReceptionistChoice: async () => [{ studio_id: studio }] }));
vi.mock("@/lib/studio/owned-studio", () => ({ isActiveStudioOwner: async () => true }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: (...args: unknown[]) => capture(...args) }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => ({ ok: true, jurisdiction: { country: "US" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client() }));

function client() {
  const db = createClient("https://db.example.test", "synthetic", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      const path = new URL(String(url)).pathname.split("/").pop();
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (path === "clients" || path === "practitioners") return Response.json([{ studio_id: studio, id: "p" }]);
      if (path === "studios") Object.assign(details, body);
      else if (path === "update_own_practitioner_profile") {
        details.owner = body.p_display_name;
        return Response.json(true);
      } else if (path === "studio_onboarding") {
        if (init?.method === "GET") return Response.json([progress]);
        if (init?.method === "POST" && new Headers(init.headers).get("prefer")?.includes("ignore-duplicates")) return Response.json([]);
        if (init?.method === "PATCH") {
          const filters = new URL(String(url)).searchParams;
          if (filters.get("completed_at") === "is.null" && progress.completed_at) return Response.json([]);
          if (filters.get("completed_steps") === "eq.{}" && (progress.completed_steps as string[]).length) return Response.json([]);
        }
        Object.assign(progress, body);
        return Response.json([progress]);
      } else throw new Error(String(url));
      return Response.json(null);
    } },
  });
  return { from: db.from.bind(db), rpc: db.rpc.bind(db), auth: {
    getUser: async () => ({ data: { user: { id: "u", user_metadata: metadata } } }),
    updateUser: async ({ data }: { data: Row }) => { Object.assign(metadata, data); return { error: null }; },
    signOut: async () => { signedIn = false; },
  } };
}

beforeEach(() => {
  signedIn = portal = true;
  cookies.clear();
  capture.mockClear();
  selected = null;
  metadata = { keep: true };
  progress = { studio_id: studio, completed_steps: [], current_step: "welcome" };
  details = {};
});

it.each([
  ["chooseOverviewAction", () => chooseOverviewAction(true), "open"],
  ["chooseTodayViewAction", () => chooseTodayViewAction("detailed"), "detailed"],
  ["chooseAttentionAction", () => chooseAttentionAction(true), "collapsed"],
] as const)("%s converges on one cookie", async (_, invoke, value) => {
  await replayPair(invoke);
  expect([...cookies.values()]).toEqual([value]);
});

it.each([
  ["signOut", signOut, "/login", "staff"],
  ["signOutFromGate", signOutFromGate, "/login", "staff"],
  ["portalLogoutAction", portalLogoutAction, "/portal/login", "portal"],
  ["portalSwitchAction", portalSwitchAction, "/portal/login?studio=demo", "portal"],
  ["openOwnedStudio", openOwnedStudio, "/dashboard", "select"],
  ["chooseDeskStudioAction", chooseDeskStudioAction, "/desk", "select"],
  ["switchStudioAction", switchStudioAction, "/dashboard", "select"],
  ["openRecordInStudioAction", openRecordInStudioAction, "/clients/" + record, "select"],
] as const)("%s preserves the intended session", async (_, invoke, destination, kind) => {
  const pair = await replayPair(async () => {
    const form = new FormData();
    for (const [k,v] of Object.entries({ studio_id: studio, studio: "demo", kind: "client", record_id: record })) form.set(k,v);
    return invoke(form).catch((error: Error) => error.message);
  });
  expect(pair).toEqual([destination, destination]);
  expect({ signedIn, portal, selected }).toEqual({ signedIn: kind !== "staff", portal: kind !== "portal", selected: kind === "select" ? studio : null });
});

it("keeps the selected charting view and sound settings", async () => {
  const preferences = { ...defaultSoundPreferences(), on: true };
  for (const invoke of [
    () => setChartingViewAction("current"),
    () => saveSoundPreferencesAction(notificationsViewer(studio, "p"), preferences),
  ]) expect(await replayPair(invoke)).toEqual([{ ok: true }, { ok: true }]);
  expect(readSoundPreferences(metadata, studio)).toEqual(preferences);
  expect(metadata).toMatchObject({ keep: true, charting_view: "current" });
});

it.each([
  ["setOnboardingStepAction", () => onboarding.setOnboardingStepAction("service"), { current_step: "service" }],
  ["skipPaymentsAction", onboarding.skipPaymentsAction, { skipped_steps: ["payments"], current_step: "done" }],
  ["dismissOnboardingAction", onboarding.dismissOnboardingAction, { dismissed_at: expect.any(String) }],
  ["reopenOnboardingAction", onboarding.reopenOnboardingAction, { dismissed_at: null, status: "in_progress" }],
  ["confirmStudioTimezoneAction", () => onboarding.confirmStudioTimezoneAction("America/New_York"), { completed_steps: ["timezone"], current_step: "service" }],
] as const)("%s leaves one setup state", async (_, invoke, expected) => {
  expect(await replayPair(invoke)).toEqual([{ ok: true }, { ok: true }]);
  expect(progress).toMatchObject(expected);
  if (_ === "confirmStudioTimezoneAction") expect(details.timezone).toBe("America/New_York");
});

it("saves one profile for both submissions", async () => {
  expect(await replayPair(() => onboarding.saveStudioDetailsAction("Demo", "Sam"))).toEqual([{ ok: true }, { ok: true }]);
  expect(details).toEqual({ name: "Demo", owner: "Sam" });
});

it("seed 6201 acknowledges the welcome once and ignores a late retry after completion", async () => {
  expect(await replayPair(onboarding.acknowledgeWelcomeAction)).toEqual([{ ok: true }, { ok: true }]);
  expect(progress.completed_steps).toEqual(["welcome"]);
  expect(capture).toHaveBeenCalledTimes(1);
  Object.assign(progress, { completed_at: "2030-01-01", status: "completed", current_step: "done" });
  await onboarding.acknowledgeWelcomeAction();
  expect(progress).toMatchObject({ status: "completed", current_step: "done" });
  expect(capture).toHaveBeenCalledTimes(1);
});
