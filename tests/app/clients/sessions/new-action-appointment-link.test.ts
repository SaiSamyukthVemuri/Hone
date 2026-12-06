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

const ACTION_PATH = path.resolve(
  __dirname,
  "../../../../app/(app)/clients/[id]/sessions/new/actions.ts",
);
const SOURCE = readFileSync(ACTION_PATH, "utf8");

const REFUSAL_SRC = readFileSync(path.resolve(__dirname, "../../../../lib/sessions/session-start-refusal.ts"), "utf8");

describe("startSessionAction lineage + safety contract for appointment_id", () => {
  it("reads appointment_id from formData", () => {
    expect(SOURCE).toMatch(
      /formData\.get\(\s*["']appointment_id["']\s*\)/,
    );
  });

  it("applies a UUID sanity check before the DB lookup", () => {
    expect(SOURCE).toMatch(/UUID_RE/);
    expect(SOURCE).toMatch(/UUID_RE\.test\(/);
  });

  it("looks the appointment up via the authenticated RLS client (no admin client for the lineage check)", () => {
    expect(SOURCE).toMatch(/from\("appointments"\)/);
    expect(SOURCE).not.toMatch(/admin-server/);
    expect(SOURCE).not.toMatch(/mark_appointment_complete/);
    expect(SOURCE).not.toMatch(/autoSendPostcareOnComplete/);
  });

  it("selects studio_id, client_id, practitioner_id (and PR #180 also status + ends_at) from the appointment row", () => {
    expect(SOURCE).toMatch(
      /\.select\(\s*["']id, studio_id, client_id, practitioner_id, status, ends_at["']\s*\)/,
    );
  });

  it("validates studio_id lineage server-side", () => {
    expect(SOURCE).toMatch(/classifyAppointmentForStart\(appt as StartAppointmentLookup \| null, \{ studioId: studio\.id,/);
    expect(REFUSAL_SRC).toMatch(/appt\.studio_id !== ctx\.studioId/);
  });

  it("validates client_id lineage server-side", () => {
    expect(SOURCE).toMatch(/clientId, practitionerId: practitioner\.id/);
    expect(REFUSAL_SRC).toMatch(/appt\.client_id !== ctx\.clientId/);
  });

  it("validates practitioner_id lineage server-side (non-null case)", () => {
    expect(REFUSAL_SRC).toMatch(/appt\.practitioner_id && appt\.practitioner_id !== ctx\.practitionerId/);
  });

  it("answers a practitioner mismatch with the stable refusal, not a thrown error", () => {
    expect(SOURCE).toMatch(/if \(decided\.refusal\) \{\s*redirect\(sessionStartRefusalHref\(clientId, appointmentIdRaw, decided\.refusal\)\);/);
    expect(SOURCE).not.toMatch(/throw new Error\("Appointment is assigned to a different practitioner\."\)/);
    const REFUSAL = readFileSync(
      path.resolve(__dirname, "../../../../lib/sessions/session-start-refusal.ts"),
      "utf8",
    );
    expect(REFUSAL).toMatch(
      /ASSIGNED_ELSEWHERE_RAISED = "Appointment is assigned to a different practitioner\."/,
    );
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

  it("writes appointment_id on insert when validated, null otherwise", () => {
    expect(SOURCE).toMatch(/let appointmentId:\s*string\s*\|\s*null\s*=\s*null/);
    expect(SOURCE).toMatch(/appointment_id:\s*appointmentId/);
  });

  it("on coalesce reuse, promotes null -> validated id (never overwrites a non-null link)", () => {
    const MIGRATION = readFileSync(
      "supabase/migrations/0167_session_write_commands.sql",
      "utf8",
    );
    const seg = MIGRATION.slice(
      MIGRATION.indexOf("function public.start_session("),
    );
    const body = seg.slice(0, seg.indexOf("$$;"));
    expect(body).toMatch(/for update/);
    expect(body).toMatch(/if p_appointment_id is not null and v_existing_appt is null then/);
    expect(body).toMatch(/and s\.appointment_id is null/);
  });

  it("a non-fatal link-update failure does not break session creation", () => {
    expect(SOURCE).not.toMatch(/session_appointment_link_update_failed/);
    expect(SOURCE).toMatch(/mapSessionCommandError\(startErr\)/);
  });
});

const PAGE_PATH = path.resolve(
  __dirname,
  "../../../../app/(app)/clients/[id]/sessions/new/page.tsx",
);
const PAGE_SOURCE = readFileSync(PAGE_PATH, "utf8");
const PICKER_SOURCE = readFileSync(
  path.resolve(
    __dirname,
    "../../../../app/(app)/clients/[id]/sessions/new/ModalityPicker.tsx",
  ),
  "utf8",
);

describe("new-session page carries appointment_id from search params", () => {
  it("accepts an optional appointment_id search parameter", () => {
    expect(PAGE_SOURCE).toMatch(/appointment_id\?:\s*string/);
  });

  it("guards the search-param value with a UUID match", () => {
    expect(PAGE_SOURCE).toMatch(/isAppointmentUuid\(sp\.appointment_id\)/);
    expect(REFUSAL_SRC).toMatch(/APPOINTMENT_UUID_RE\.test\(/);
  });

  it("renders a hidden appointment_id input in the modality picker", () => {
    expect(PICKER_SOURCE).toMatch(
      /<input[^>]*type="hidden"[^>]*name="appointment_id"[^>]*\/>/,
    );
    expect(PAGE_SOURCE).toMatch(/<ModalityPicker[^>]*appointmentId=\{appointmentId\}/);
  });

  it("does not render the hidden input when no appointment id is present", () => {
    expect(PICKER_SOURCE).toMatch(/\{appointmentId && \(/);
  });
});

describe("write-forward surfaces include ?appointment_id in the chart-session link", () => {
  it("client appointment timeline component passes appointment_id on the Chart session link", () => {
    const text = readFileSync(
      path.resolve(
        __dirname,
        "../../../../components/client-appointment-timeline.tsx",
      ),
      "utf8",
    );
    expect(text).toMatch(
      /\/clients\/\$\{clientId\}\/sessions\/new\?appointment_id=\$\{encodeURIComponent\(row\.id\)\}/,
    );
  });

  it("appointment detail Chart session card links to /sessions/new with appointment_id", () => {
    const text = readFileSync(
      path.resolve(__dirname, "../../../../app/(app)/calendar/[id]/page.tsx"),
      "utf8",
    );
    expect(text).toMatch(
      /\/clients\/\$\{clientId\}\/sessions\/new\?appointment_id=\$\{[^}]*appointmentId[^}]*\}/,
    );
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
    expect(runtime.analytics).not.toHaveBeenCalled();
    expect(runtime.revalidate).not.toHaveBeenCalled();
    expect(sessionFilters).toEqual([["id", "chart"], ["studio_id", "studio"], ["client_id", "client"]]);
  });
  it("opens the chart for a PAST CONFIRMED appointment B without completing it, sending postcare or touching payment", async () => {
    await expect(startSessionAction(form())).rejects.toThrow("REDIRECT:/clients/client/sessions/chart");
    expect(runtime.adminRpc).not.toHaveBeenCalled();
    expect(runtime.postcare).not.toHaveBeenCalled();
    expect(runtime.revalidate).toHaveBeenCalledWith(`/calendar/${appointmentB}`);
  });
  it("preserves chart-without-appointment starts without an appointment side effect", async () => {
    await expect(startSessionAction(form(""))).rejects.toThrow("REDIRECT:/clients/client/sessions/chart");
    expect(runtime.from).not.toHaveBeenCalled();
    expect(runtime.adminRpc).not.toHaveBeenCalled();
    expect(runtime.postcare).not.toHaveBeenCalled();
  });
});
