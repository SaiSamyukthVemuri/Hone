import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-44 slice 1b: every server action behind an owner-managed Settings section
// refuses a signed-in practitioner ON THE SERVER, before any write. Hiding the
// nav entry and refusing the page are navigation; this is the authority.
//
// Sections covered: Client forms & care (postcare, policy, consent forms, client
// portal), Messages (email, text messages), Team, Business (studio details,
// display, self-service, managed appointments, payments, fees, import, data,
// tracking), Analytics / statements exports (route handlers).
//
// Each action is called as a practitioner with input an owner could submit. It
// must (a) answer with an owner refusal (a returned refusal or a thrown error
// naming the owner), and (b) make no write: no insert/update/upsert/delete/rpc
// on either the session or the service-role client. Synthetic ids only.

const PRACTITIONER = {
  practitioner: { id: "00000000-0000-4000-8000-0000000000p1", role: "practitioner", active: true, user_id: "00000000-0000-4000-8000-0000000000u1" },
  studio: { id: "00000000-0000-4000-8000-0000000000s1", name: "Synthetic Studio", slug: "synthetic", timezone: "UTC" },
  user: { id: "00000000-0000-4000-8000-0000000000u1" },
};

const h = vi.hoisted(() => ({ writes: [] as string[], clients: [] as string[] }));

// A database client that answers every read with nothing and records every write.
function recordingClient(kind: string) {
  h.clients.push(kind);
  const WRITES = new Set(["insert", "update", "upsert", "delete"]);
  const chain = (table: string): unknown =>
    new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === "then") return (res: (v: unknown) => unknown) => res({ data: null, error: null, count: 0 });
          if (WRITES.has(prop)) h.writes.push(`${kind}:${table}.${prop}`);
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
          return () => chain(table);
        },
      },
    );
  return {
    from: (table: string) => chain(table),
    rpc: (name: string) => {
      h.writes.push(`${kind}:rpc.${name}`);
      return chain(`rpc:${name}`);
    },
    auth: { getUser: async () => ({ data: { user: PRACTITIONER.user }, error: null }) },
    storage: { from: () => chain("storage") },
  };
}

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_noStore: vi.fn() }));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("@/lib/supabase/queries", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getCurrentPractitionerWithStudio: vi.fn(async () => PRACTITIONER),
  requirePractitionerWithStudio: vi.fn(async () => PRACTITIONER),
  getCurrentPractitioner: vi.fn(async () => PRACTITIONER.practitioner),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => recordingClient("session")) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn(() => recordingClient("admin")) }));

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

type Call = () => Promise<unknown>;

const ACTIONS: Record<string, Record<string, Call>> = {
  "Client forms & care": {
    updateStudioPostcareAction: async () =>
      (await import("@/app/(app)/settings/studio/actions")).updateStudioPostcareAction(
        fd({ postcare_instructions: "Keep the area clean.", postcare_enabled: "on" }),
      ),
    updateStudioPolicyAction: async () =>
      (await import("@/app/(app)/settings/studio/actions")).updateStudioPolicyAction(
        fd({ cancellation_policy: "24 hours notice, please." }),
      ),
    createConsentTemplateAction: async () =>
      (await import("@/app/(app)/settings/consent/actions")).createConsentTemplateAction(
        fd({ title: "Synthetic consent", body: "I agree to treatment." }),
      ),
    updateConsentTemplateAction: async () =>
      (await import("@/app/(app)/settings/consent/actions")).updateConsentTemplateAction(
        fd({ id: "00000000-0000-4000-8000-0000000000c1", title: "Synthetic consent", body: "I agree.", expected_version: "1" }),
      ),
    setConsentTemplateStatusAction: async () =>
      (await import("@/app/(app)/settings/consent/actions")).setConsentTemplateStatusAction(
        fd({ id: "00000000-0000-4000-8000-0000000000c1", status: "archived" }),
      ),
    setConsentTemplateLiveAction: async () =>
      (await import("@/app/(app)/settings/consent/actions")).setConsentTemplateLiveAction(
        fd({ id: "00000000-0000-4000-8000-0000000000c1", is_live: "true" }),
      ),
    editPortalPresentation: async () =>
      (await import("@/app/(app)/settings/studio/client-portal/actions")).editPortalPresentation(
        PRACTITIONER.studio.id, 0, "publish",
      ),
  },
  Messages: {
    setStudioEmailSettingsAction: async () =>
      (await import("@/app/(app)/settings/studio/actions")).setStudioEmailSettingsAction(
        fd({ reminders_enabled: "on", reminder_hours: "24" }),
      ),
    setStudioSmsSettingsAction: async () =>
      (await import("@/app/(app)/settings/studio/sms-settings-actions")).setStudioSmsSettingsAction(
        fd({ sms_enabled: "on" }),
      ),
  },
  Team: {
    invitePractitionerAction: async () =>
      (await import("@/app/(app)/settings/team/actions")).invitePractitionerAction(
        fd({ email: "synthetic.colleague@harness.local", display_name: "Synthetic Colleague", role: "practitioner" }),
      ),
    revokeInvitationAction: async () =>
      (await import("@/app/(app)/settings/team/actions")).revokeInvitationAction(
        fd({ id: "00000000-0000-4000-8000-0000000000i1" }),
      ),
    removePractitionerAction: async () =>
      (await import("@/app/(app)/settings/team/actions")).removePractitionerAction(
        fd({ id: "00000000-0000-4000-8000-0000000000p2" }),
      ),
    setReceptionistActiveAction: async () =>
      (await import("@/app/(app)/settings/team/receptionist-actions")).setReceptionistActiveAction(
        fd({ id: "00000000-0000-4000-8000-0000000000r1", active: "false" }),
      ),
  },
  Business: {
    updateStudioAction: async () =>
      (await import("@/app/(app)/settings/studio/actions")).updateStudioAction(
        fd({ name: "Synthetic Studio", timezone: "UTC" }),
      ),
    updateStudioDisplayPreferencesAction: async () =>
      (await import("@/app/(app)/settings/studio/actions")).updateStudioDisplayPreferencesAction(
        fd({ time_format: "24h" }),
      ),
    setClientSelfServiceAction: async () =>
      (await import("@/app/(app)/settings/studio/actions")).setClientSelfServiceAction(
        fd({ client_self_service: "on" }),
      ),
    setStudioManagedAppointmentsAction: async () =>
      (await import("@/app/(app)/settings/studio/actions")).setStudioManagedAppointmentsAction(
        fd({ studio_managed_appointments: "on" }),
      ),
    startStripeConnectOnboardingAction: async () =>
      (await import("@/app/(app)/settings/payments/actions")).startStripeConnectOnboardingAction(),
    refreshStripeStatusAction: async () =>
      (await import("@/app/(app)/settings/payments/actions")).refreshStripeStatusAction(),
    openStripeDashboardAction: async () =>
      (await import("@/app/(app)/settings/payments/actions")).openStripeDashboardAction(),
    updateStudioFeeAmountsAction: async () =>
      (await import("@/app/(app)/settings/payments/fee-amounts-actions")).updateStudioFeeAmountsAction(
        fd({ cancellation_fee: "25.00", no_show_fee: "50.00" }),
      ),
    setManualFeeEnabledAction: async () =>
      (await import("@/app/(app)/settings/payments/fee-settings-actions")).setManualFeeEnabledAction({
        feeType: "no_show", enabled: true, expectedEnabled: false,
      } as never),
    saveManualFeeRuleAction: async () =>
      (await import("@/app/(app)/settings/payments/fee-settings-actions")).saveManualFeeRuleAction({
        feeType: "no_show", mode: "fixed", valueText: "25.00",
      } as never),
    setManualFeeModeAction: async () =>
      (await import("@/app/(app)/settings/payments/fee-settings-actions")).setManualFeeModeAction({
        feeType: "no_show", mode: "percent", expectedMode: "fixed",
      } as never),
    setManualFeePercentAction: async () =>
      (await import("@/app/(app)/settings/payments/fee-settings-actions")).setManualFeePercentAction({
        feeType: "no_show", percentText: "50", expectedBp: null,
      } as never),
    saveCancellationFeeRulesAction: async () =>
      (await import("@/app/(app)/settings/payments/cancellation-fee-actions")).saveCancellationFeeRulesAction({
        expectedRevision: 0, noticeHours: 24, noticeMode: "fixed", noticeValue: 2500,
        sameDayMode: "percent", sameDayValue: 5000, policyHash: "a".repeat(64), policyReviewed: true,
      } as never),
    setCancellationFeeRulesEnabledAction: async () =>
      (await import("@/app/(app)/settings/payments/cancellation-fee-actions")).setCancellationFeeRulesEnabledAction({
        expectedRevision: 1, enabled: true,
      }),
    previewImportAction: async () =>
      (await import("@/app/(app)/settings/import/actions")).previewImportAction("name,email\nSynthetic,s@harness.local"),
    confirmImportAction: async () =>
      (await import("@/app/(app)/settings/import/actions")).confirmImportAction("name,email\nSynthetic,s@harness.local", "csv"),
    exportStudioDataAction: async () =>
      (await import("@/app/(app)/settings/data/actions")).exportStudioDataAction(),
    saveTrackingProviderConfigAction: async () =>
      (await import("@/app/(app)/settings/tracking/actions")).saveTrackingProviderConfigAction(
        fd({ provider: "meta", pixel_id: "123", token: "synthetic" }),
      ),
    clearTrackingTokenAction: async () =>
      (await import("@/app/(app)/settings/tracking/actions")).clearTrackingTokenAction(fd({ provider: "meta" })),
  },
};

// Every refusal names the owner, except the data export, whose fixed refusal is
// "You do not have permission to export data." (pinned in its own tests).
const OWNER_REFUSAL = /owner|do not have permission/i;

async function outcome(call: Call): Promise<string> {
  try {
    return JSON.stringify((await call()) ?? null);
  } catch (e) {
    return `THREW:${e instanceof Error ? e.message : String(e)}`;
  }
}

describe("HON-44: owner-managed Settings actions refuse a practitioner on the server", () => {
  beforeEach(() => {
    h.writes.length = 0;
    h.clients.length = 0;
  });

  for (const [section, actions] of Object.entries(ACTIONS)) {
    describe(section, () => {
      it.each(Object.keys(actions))("%s refuses with an owner message and writes nothing", async (name) => {
        const out = await outcome(actions[name]);
        expect(out, name).toMatch(OWNER_REFUSAL);
        expect(out, name).not.toMatch(/REDIRECT:/);
        expect(h.writes, name).toEqual([]);
      });
    });
  }
});

describe("HON-44: Analytics and statement exports refuse a practitioner", () => {
  const ROUTES = {
    "/financials/analytics/export.csv": () => import("@/app/(app)/financials/analytics/export.csv/route"),
    "/financials/analytics/clients/export.csv": () => import("@/app/(app)/financials/analytics/clients/export.csv/route"),
    "/financials/statements/[clientId]/export.csv": () => import("@/app/(app)/financials/statements/[clientId]/export.csv/route"),
  } as const;

  beforeEach(() => {
    h.writes.length = 0;
    h.clients.length = 0;
  });

  it.each(Object.keys(ROUTES))("GET %s is refused before any database client exists", async (route) => {
    const mod = (await ROUTES[route as keyof typeof ROUTES]()) as { GET: (...a: unknown[]) => Promise<Response> };
    const res = await mod.GET(new Request(`http://localhost${route.replace("[clientId]", "c1")}`), {
      params: Promise.resolve({ clientId: "00000000-0000-4000-8000-0000000000c2" }),
    });
    expect(res.status, route).toBeGreaterThanOrEqual(400);
    expect(res.status, route).toBeLessThan(500);
    expect(res.headers.get("content-type") ?? "", route).not.toMatch(/csv/);
    expect(h.clients, route).toEqual([]);
  });
});
