import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const runtime = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), adminRpc: vi.fn(), revalidate: vi.fn(),
  confirmed: vi.fn(), postcare: vi.fn(), analytics: vi.fn(),
}));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: runtime.revalidate }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: runtime.from, rpc: runtime.rpc }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "practitioner" }, studio: { id: "studio" } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: runtime.adminRpc }) }));
vi.mock("@/app/(app)/calendar/postcare-auto-send", () => ({ autoSendPostcareOnComplete: runtime.postcare }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: runtime.analytics }));
vi.mock("@/lib/observability/perf-timing", () => ({ timed: async (name: string, fn: () => unknown) => {
  const result = await fn();
  if (name === "session-start.confirmation") runtime.confirmed();
  return result;
}, startPerfSpan: () => ({ end: vi.fn() }) }));
import { startSessionAction } from "../../../../app/(app)/clients/[id]/sessions/new/actions";
const ACTION_PATH = path.resolve(
  __dirname,
  "../../../../app/(app)/clients/[id]/sessions/new/actions.ts",
);
const SOURCE = readFileSync(ACTION_PATH, "utf8");
describe("startSessionAction lineage + safety contract for appointment_id", () => {
  it("looks the appointment up via the authenticated RLS client (no admin client for the lineage check)", () => {
    expect(SOURCE).toMatch(/from\("appointments"\)/);
    expect(SOURCE).not.toMatch(/admin-server/);
    expect(SOURCE).not.toMatch(/mark_appointment_complete/);
    expect(SOURCE).not.toMatch(/autoSendPostcareOnComplete/);
  });
  it("never trusts a client-supplied studio_id / practitioner_id on insert", () => {
    const params = SOURCE.slice(
      SOURCE.indexOf('rpc("start_session"'),
      SOURCE.indexOf("});", SOURCE.indexOf('rpc("start_session"')),
    );
    expect(params).toMatch(/p_client_id: clientId/);
    expect(params).toMatch(/p_modality: modality/);
    expect(params).toMatch(/p_studio_id: studio\.id/);
    expect(params).not.toMatch(/p_studio_id:\s*(formData|sp|searchParams|params)\b/);
    expect(params).not.toMatch(/practitioner/i);
    expect(SOURCE).toMatch(
      /const\s*\{[^}]*studio[^}]*\}\s*=\s*await\s+(?:timed\(\s*"[^"]+",\s*\(\)\s*=>\s*getCurrentPractitionerWithStudio\(\)\s*,?\s*\)|getCurrentPractitionerWithStudio\(\))\s*;/,
    );
    if (/timed\(\s*"session-start\.identity"/.test(SOURCE)) {
      expect(SOURCE).toMatch(
        /import \{[^}]*timed[^}]*\} from "@\/lib\/observability\/perf-timing"/,
      );
    }
    expect(SOURCE).not.toMatch(/formData\.get\(\s*["'`][^"'`]*studio/i);
    const M0167 = readFileSync(
      "supabase/migrations/0167_session_write_commands.sql",
      "utf8",
    );
    const seg = M0167.slice(M0167.indexOf("function public.start_session("));
    expect(seg.slice(0, seg.indexOf(")"))).not.toMatch(/p_studio_id|p_practitioner_id/);
    const M0181 = readFileSync(
      "supabase/migrations/0181_multi_studio_command_authority.sql",
      "utf8",
    );
    expect(M0181).toMatch(/p_studio_id\s+uuid/);
    expect(M0181).not.toMatch(/p_practitioner_id/);
  });
});
describe("CLN-002 committed appointment lineage before action side effects", () => {
  const appointmentB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  let linked: { data: { appointment_id: string | null } | null; error: { message: string } | null };
  const sessionFilters: Array<[string, unknown]> = [];
  beforeEach(() => {
    vi.clearAllMocks();
    sessionFilters.length = 0;
    linked = { data: { appointment_id: appointmentB }, error: null };
    runtime.rpc.mockResolvedValue({ data: [{ session_id: "chart", reused: true }], error: null });
    runtime.adminRpc.mockResolvedValue({ error: null });
    runtime.postcare.mockResolvedValue(undefined);
    runtime.from.mockImplementation((table: string) => {
      const chain = {
        select: vi.fn(() => chain),
        eq: vi.fn((key: string, value: unknown) => {
          if (table === "sessions") sessionFilters.push([key, value]);
          return chain;
        }),
        maybeSingle: vi.fn(async () => table === "sessions" ? linked : ({
          data: { id: appointmentB, studio_id: "studio", client_id: "client", practitioner_id: "practitioner", status: "confirmed", ends_at: "2020-01-01T00:00:00Z" }, error: null,
        })),
      };
      return chain;
    });
  });
  function form(appointment = appointmentB) {
    const data = new FormData();
    data.set("client_id", "client"); data.set("modality", "electrolysis");
    if (appointment) data.set("appointment_id", appointment);
    return data;
  }
  it.each([
    ["appointment A", { data: { appointment_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }, error: null }],
    ["unlinked chart", { data: { appointment_id: null }, error: null }],
    ["invisible chart", { data: null, error: null }],
    ["read failure", { data: null, error: { message: "unavailable" } }],
  ] as const)("refuses %s without completing B, postcare, analytics or redirect", async (_name, result) => {
    linked = result;
    await expect(startSessionAction(form())).rejects.toThrow("The chart could not be linked to this appointment");
    expect(runtime.adminRpc).not.toHaveBeenCalled();
    expect(runtime.postcare).not.toHaveBeenCalled();
    expect(runtime.confirmed).not.toHaveBeenCalled();
    expect(runtime.analytics).not.toHaveBeenCalled();
    expect(runtime.revalidate).not.toHaveBeenCalled();
    expect(sessionFilters).toEqual([["id", "chart"], ["studio_id", "studio"], ["client_id", "client"]]);
  });
  it("records confirmation only after the committed appointment matches", async () => {
    await expect(startSessionAction(form())).rejects.toThrow("REDIRECT:/clients/client/sessions/chart");
    expect(runtime.confirmed).toHaveBeenCalledTimes(1);
    expect(runtime.confirmed.mock.invocationCallOrder[0]).toBeGreaterThan(runtime.from.mock.invocationCallOrder.at(-1)!);
    expect(runtime.confirmed.mock.invocationCallOrder[0]).toBeLessThan(runtime.analytics.mock.invocationCallOrder[0]);
  });
  it("does not count an empty RPC result as a confirmed start", async () => {
    runtime.rpc.mockResolvedValue({ data: [], error: null });
    await expect(startSessionAction(form())).rejects.toThrow("Failed to start session");
    expect(runtime.confirmed).not.toHaveBeenCalled();
  });
  it("preserves chart-without-appointment starts without an appointment side effect", async () => {
    await expect(startSessionAction(form(""))).rejects.toThrow("REDIRECT:/clients/client/sessions/chart");
    expect(runtime.from).not.toHaveBeenCalled();
    expect(runtime.adminRpc).not.toHaveBeenCalled();
    expect(runtime.postcare).not.toHaveBeenCalled();
  });
});

describe("HON-202: a paused studio's chart refusal is a page, not the generic error", () => {
  const client = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const form = (appointment?: string) => {
    const f = new FormData();
    f.set("client_id", client);
    f.set("modality", "electrolysis");
    if (appointment) f.set("appointment_id", appointment);
    return f;
  };
  beforeEach(() => vi.clearAllMocks());
  it.each(["subscription_payment_required", "subscription_canceled"])(
    "the database's %s refusal redirects to the paused message, with no appointment",
    async (raised) => {
      runtime.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: raised } });
      await expect(startSessionAction(form())).rejects.toThrow(
        `REDIRECT:/clients/${client}/sessions/new?refused=billing_paused`,
      );
    },
  );
  it("control: any other start failure still throws the generic error", async () => {
    runtime.rpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "something else" } });
    await expect(startSessionAction(form())).rejects.toThrow(/^Failed to start session/);
  });
});
