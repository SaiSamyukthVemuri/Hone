import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const runtime = vi.hoisted(() => ({
  from: vi.fn(), rpc: vi.fn(), adminRpc: vi.fn(), revalidate: vi.fn(),
  postcare: vi.fn(), analytics: vi.fn(),
}));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`REDIRECT:${url}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: runtime.revalidate }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: runtime.from, rpc: runtime.rpc }) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "practitioner" }, studio: { id: "studio" } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc: runtime.adminRpc }) }));
vi.mock("@/app/(app)/calendar/postcare-auto-send", () => ({ autoSendPostcareOnComplete: runtime.postcare }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: runtime.analytics }));
vi.mock("@/lib/observability/perf-timing", () => ({ timed: async (_name: string, fn: () => unknown) => fn(), startPerfSpan: () => ({ end: vi.fn() }) }));
import { startSessionAction } from "../../../../app/(app)/clients/[id]/sessions/new/actions";

// PR #156 (migration 0068). The new-session server action is the
// single writer of sessions.appointment_id. Pin the lineage and
// safety invariants as text so a refactor that drops the studio /
// client / UUID checks is caught before merge.

const ACTION_PATH = path.resolve(
  __dirname,
  "../../../../app/(app)/clients/[id]/sessions/new/actions.ts",
);
const SOURCE = readFileSync(ACTION_PATH, "utf8");

describe("startSessionAction lineage + safety contract for appointment_id", () => {

  it("looks the appointment up via the authenticated RLS client (no admin client for the lineage check)", () => {
    // The PR #156 lineage check runs as the authenticated practitioner;
    // RLS already blocks foreign rows. The appointment SELECT must
    // therefore happen via the createClient from lib/supabase/server,
    // not the service-role admin client.
    //
    // HON-45 (Sam's decision) REMOVED the PR #180 auto-complete helper, which was the only
    // reason this action ever touched the admin client. Starting a chart no longer completes
    // the appointment, so the action must hold NO admin client and name no completion command.
    expect(SOURCE).toMatch(/from\("appointments"\)/);
    expect(SOURCE).not.toMatch(/admin-server/);
    expect(SOURCE).not.toMatch(/mark_appointment_complete/);
    expect(SOURCE).not.toMatch(/autoSendPostcareOnComplete/);
  });

  it("never trusts a client-supplied studio_id / practitioner_id on insert", () => {
    // studio_id and practitioner_id on the insert payload must come
    // from the server-resolved practitioner+studio, never from the
    // form. The form only supplies client_id (the route param) and
    // modality (the button identity) and the optional appointment_id.
    //
    // L18 Phase 3 sent NEITHER value: 0167's start_session derived the studio
    // itself. 0181 REVERSED HALF of that, and the reversal is the fix for a
    // production P1 — 0167 derived the studio with an unordered `limit 1` over
    // every active membership, so a practitioner active in two studios could
    // render the page against the SELECTED studio and have the command run
    // against the other one ("Client not found in this studio.", HTTP 500).
    //
    // So p_studio_id IS now sent. The invariant this case actually protects is
    // unchanged and is asserted directly instead of by absence: the value comes
    // from the SERVER-RESOLVED studio, and no studio ever comes from the form.
    // The practitioner is still never sent — the command derives it from the
    // named studio's own membership row.
    const params = SOURCE.slice(
      SOURCE.indexOf('rpc("start_session"'),
      SOURCE.indexOf("});", SOURCE.indexOf('rpc("start_session"')),
    );
    expect(params).toMatch(/p_client_id: clientId/);
    expect(params).toMatch(/p_modality: modality/);
    // Server-resolved, and ONLY server-resolved.
    expect(params).toMatch(/p_studio_id: studio\.id/);
    expect(params).not.toMatch(/p_studio_id:\s*(formData|sp|searchParams|params)\b/);
    expect(params).not.toMatch(/practitioner/i);
    // `studio` exists in scope only because the action resolved it server-side.
    //
    // SESSION-START-01 slice 2A widened the SHAPE, not the property. The
    // resolution may now sit inside a perf-timing wrapper, which returns its
    // callback's result untouched and cannot substitute a value. What is still
    // required is exactly what was required before: a destructure containing
    // `studio`, assigned from an awaited getCurrentPractitionerWithStudio()
    // call. An arbitrary expression, a different function, or a value reaching
    // `studio` from anywhere else all still fail this.
    expect(SOURCE).toMatch(
      /const\s*\{[^}]*studio[^}]*\}\s*=\s*await\s+(?:timed\(\s*"[^"]+",\s*\(\)\s*=>\s*getCurrentPractitionerWithStudio\(\)\s*,?\s*\)|getCurrentPractitionerWithStudio\(\))\s*;/,
    );
    // The wrapper, when present, must be the timing primitive and nothing else.
    if (/timed\(\s*"session-start\.identity"/.test(SOURCE)) {
      expect(SOURCE).toMatch(
        /import \{[^}]*timed[^}]*\} from "@\/lib\/observability\/perf-timing"/,
      );
    }
    // …and the form still supplies nothing tenant-scoped.
    expect(SOURCE).not.toMatch(/formData\.get\(\s*["'`][^"'`]*studio/i);

    // The 0167 signature is FROZEN (applied migrations are never edited); the
    // studio-aware signature is introduced by 0181.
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

// ---------------------------------------------------------------------------
// New session page forwards ?appointment_id into the form, with a
// matching UUID guard so a malformed search-param falls through to the
// client-scoped (null) path without breaking the page render.
// ---------------------------------------------------------------------------

// SESSION-START-01 moved the two per-card <form>s into ONE client picker, so
// the appointment_id carrier moved with them. The guard below follows the
// carrier rather than being deleted: dropping it would retire a pin that
// exists to stop a refactor silently leaving the FK null.

// ---------------------------------------------------------------------------
// Two upstream surfaces forward ?appointment_id. Pin them so a future
// refactor does not silently drop the carrier and leave the FK stuck
// at null for new appointment-context flows.
// ---------------------------------------------------------------------------

// Exercise the real action against an old/skewed command response, before any
// completion/postcare/redirect. No database or provider process is involved.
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
    expect(runtime.analytics).not.toHaveBeenCalled();
    expect(runtime.revalidate).not.toHaveBeenCalled();
    expect(sessionFilters).toEqual([["id", "chart"], ["studio_id", "studio"], ["client_id", "client"]]);
  });
  it("preserves chart-without-appointment starts without an appointment side effect", async () => {
    await expect(startSessionAction(form(""))).rejects.toThrow("REDIRECT:/clients/client/sessions/chart");
    expect(runtime.from).not.toHaveBeenCalled();
    expect(runtime.adminRpc).not.toHaveBeenCalled();
    expect(runtime.postcare).not.toHaveBeenCalled();
  });
});
