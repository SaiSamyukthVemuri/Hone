import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PaymentsView } from "@/app/(app)/settings/payments/PaymentsView";

const state = vi.hoisted(() => ({
  role: "owner",
  templateFailed: false,
  starts: [] as [string, number][],
  checkKey: vi.fn(async () => true),
}));

vi.mock("@/lib/supabase/queries", () => ({
  requirePractitionerWithStudio: async () => ({
    studio: { id: "studio-test" }, practitioner: { role: state.role },
  }),
}));
vi.mock("@/lib/stripe/studio-publishable-key", () => ({ studioPublishableKeyOk: state.checkKey }));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async () => ({ ok: false, reason: "missing" }),
}));
vi.mock("@/app/(app)/settings/payments/PaymentsSettings", () => ({ PaymentsSettings: () => null }));
vi.mock("@/app/(app)/settings/payments/FeeAmountsCard", () => ({ FeeAmountsCard: () => null }));
vi.mock("@/app/(app)/settings/payments/CancellationFeeRulesCard", () => ({ CancellationFeeRulesCard: () => null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    async function read(source: string) {
      state.starts.push([source, Date.now()]);
      await new Promise((resolve) => setTimeout(resolve, 40));
      const failed = source === "consent_form_templates" && state.templateFailed;
      return { data: null, count: 1, error: failed ? { code: "42501" } : null };
    }
    return {
      rpc: (name: string, args: unknown) => {
        expect(args).toEqual({ p_studio_id: "studio-test", p_stripe_livemode: false });
        return read(name);
      },
      from: (table: string) => {
        const q = {
          select: () => q, limit: () => q,
          eq: (field: string, value: unknown) => {
            if (field === "studio_id") expect(value).toBe("studio-test");
            return q;
          },
          gt: () => read(table), maybeSingle: () => read(table),
        };
        return q;
      },
    };
  },
}));

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  state.starts = [];
  state.templateFailed = false;
  state.role = "owner";
  state.checkKey.mockClear();
});
afterEach(() => { vi.useRealTimers(); });

it("runs independent owner display reads together and checks the key after the template", async () => {
  const page = PaymentsView({ view: "card-on-file" });
  await vi.advanceTimersByTimeAsync(39);
  expect(state.checkKey).not.toHaveBeenCalled();
  await vi.runAllTimersAsync();
  await page;
  expect(state.starts).toEqual([
    ["get_studio_payment_settings_display", 0], ["services", 0], ["consent_form_templates", 0],
  ]);
  expect(state.checkKey).toHaveBeenCalledWith("studio-test");
});

it("keeps card readiness unknown when the template read fails", async () => {
  state.templateFailed = true;
  const page = PaymentsView({ view: "card-on-file" });
  await vi.runAllTimersAsync();
  await page;
  expect(state.checkKey).not.toHaveBeenCalled();
});

it("does not start owner reads for a practitioner", async () => {
  state.role = "practitioner";
  const page = PaymentsView({ view: "card-on-file" });
  await vi.runAllTimersAsync();
  await page;
  expect(state.starts).toEqual([]);
  expect(state.checkKey).not.toHaveBeenCalled();
});

it("skips the service count on setup where the checklist is hidden", async () => {
  const page = PaymentsView({ view: "setup" });
  await vi.runAllTimersAsync();
  await page;
  expect(state.starts).toEqual([
    ["get_studio_payment_settings_display", 0], ["consent_form_templates", 0],
  ]);
});
