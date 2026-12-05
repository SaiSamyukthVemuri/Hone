// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";

// HON-48 A1, Codex P2 on #1961. PostgREST caps every response at max_rows
// (supabase/config.toml: 1000). A studio with 101 services x 10 practitioners
// has 1,010 eligibility rows; a single unbounded read silently dropped the last
// 10, those boxes rendered unticked, and saving that service then REMOVED those
// practitioners. The mock below enforces the same cap, so an unpaged read fails
// here exactly as it would against the server. Synthetic data only.

const STUDIO = "11111111-1111-4111-8111-111111111111";
const MAX_ROWS = 1000;
const uuid = (prefix: string, n: number) => `${prefix}${String(n).padStart(4, "0")}-0000-4000-8000-000000000000`;
const PRACTITIONERS = Array.from({ length: 10 }, (_, i) => ({
  id: uuid("2222", i), studio_id: STUDIO, active: true, role: i === 0 ? "owner" : "practitioner",
  display_name: `Practitioner ${i}`, email: null,
}));
const SERVICES = Array.from({ length: 101 }, (_, i) => uuid("3333", i));
const ELIGIBILITY = SERVICES.flatMap((service_id) =>
  PRACTITIONERS.map((p) => ({ studio_id: STUDIO, service_id, practitioner_id: p.id })));

const s = vi.hoisted(() => ({ reads: [] as Array<{ table: string; from: number; to: number }> }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const filters: Array<[string, unknown]> = [];
      const orders: string[] = [];
      let range: [number, number] | null = null;
      const result = () => {
        const all = (table === "practitioners" ? PRACTITIONERS : table === "service_practitioners" ? ELIGIBILITY : [])
          .filter((r) => filters.every(([k, v]) => (r as Record<string, unknown>)[k] === v))
          .sort((a, b) => {
            for (const k of orders) {
              const x = String((a as Record<string, unknown>)[k]);
              const y = String((b as Record<string, unknown>)[k]);
              if (x !== y) return x < y ? -1 : 1;
            }
            return 0;
          });
        const [from, to] = range ?? [0, all.length - 1];
        s.reads.push({ table, from, to });
        // The server's cap: whatever was asked, at most MAX_ROWS come back.
        return { data: all.slice(from, Math.min(to + 1, from + MAX_ROWS)), error: null };
      };
      const q = {
        select: () => q,
        eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
        order: (k: string) => { orders.push(k); return q; },
        range: (from: number, to: number) => { range = [from, to]; return q; },
        then: (resolve: (v: unknown) => unknown) => Promise.resolve(result()).then(resolve),
      };
      return q;
    },
  }),
}));

import { loadServicePractitionerChoices } from "@/app/(app)/settings/services/service-practitioner-choices";
import { ServicePractitionersForm } from "@/app/(app)/settings/services/ServicePractitionersForm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => { s.reads = []; });

it("reads every eligibility row past the 1,000-row page boundary", async () => {
  const choices = await loadServicePractitionerChoices(STUDIO);
  expect(choices).not.toBeNull();
  const total = Object.values(choices!.eligibleByService).reduce((n, ids) => n + ids.length, 0);
  expect(total).toBe(ELIGIBILITY.length);
  for (const service of SERVICES) {
    expect(new Set(choices!.eligibleByService[service])).toEqual(new Set(PRACTITIONERS.map((p) => p.id)));
  }
  // Paged, in a stable order, stopping after the short page.
  expect(s.reads.filter((r) => r.table === "service_practitioners").map((r) => r.from)).toEqual([0, 1000]);
});

it("saving the service past the boundary keeps every eligible practitioner", async () => {
  const choices = await loadServicePractitionerChoices(STUDIO);
  const last = SERVICES[SERVICES.length - 1];
  const action = vi.fn(async (fd: FormData) => { void fd; return { ok: true as const }; });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(ServicePractitionersForm, {
    action, serviceId: last, serviceName: "Service 100", practitioners: choices!.practitioners,
    eligibleIds: choices!.eligibleByService[last] ?? [],
  })));
  await act(async () => host.querySelector("form")!.requestSubmit());
  expect(action).toHaveBeenCalledTimes(1);
  expect(new Set(action.mock.calls[0][0].getAll("practitioner_id"))).toEqual(new Set(PRACTITIONERS.map((p) => p.id)));
  await act(async () => root.unmount());
  host.remove();
});
